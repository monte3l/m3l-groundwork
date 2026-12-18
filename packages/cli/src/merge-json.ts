// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Pure, deterministic merges over parsed JSON -- the entire mechanism that
 * lets a pack extend `.claude/settings.json` (its `hooks` block and a few
 * top-level keys), `package.json`'s `scripts`, and
 * `bin/lib/verify-steps.packs.json` without `packages/cli` ever parsing
 * YAML or JavaScript. Every merge is append-only (it never rebuilds an
 * object wholesale, which would risk reordering keys Prettier would
 * otherwise preserve) and idempotent (merging the same fragment twice
 * produces the same result as merging it once). Every key taken from a
 * caller fragment is checked against `__proto__`/`constructor`/`prototype`
 * ({@link isPrototypeSensitiveKey}) before it is read or written, and such a
 * key is rejected with a thrown error rather than merged. For a pack's wiring
 * this merge-time check is defence in depth: `packs.ts`'s `loadPack` already
 * refuses the same keys in `wiring.settings`, `wiring.settingsTopLevel` and
 * `wiring.packageScripts` before fresh mode writes anything and before adopt
 * mode touches `.groundwork/`. Adopt mode's CLI never calls these merges at
 * all -- `/customize` applies a staged pack's wiring by hand, so the guard
 * that covers that path is `loadPack`'s refusal to stage such a pack, not
 * this module. The hazard this closes is local, not global: assigning
 * `obj["__proto__"] = v` on the spread-copied plain objects these merges build
 * swaps _that object's own_ prototype instead of creating an own key, so
 * `JSON.stringify` later drops the key without a word. It never reached the
 * shared `Object.prototype`; CWE-1321 is cited only because that is how the
 * weakness is catalogued.
 */

/**
 * A merge collision: the target already holds the same hook command, top-level
 * settings key or verify-step id with a different value. Thrown by
 * {@link mergeSettingsHooks}, {@link mergeSettingsTopLevel} and
 * {@link mergeVerifySteps} -- and only for a collision, so a caller can tell
 * "the project has its own, different entry here" apart from any other
 * failure (a refused prototype-sensitive key, or malformed existing data,
 * still throws a plain `Error`/`TypeError`). `mergePackageScripts` never
 * throws one: it returns its collisions instead.
 *
 * @example
 * ```ts
 * import { MergeCollisionError, mergeSettingsTopLevel } from "./merge-json.js";
 *
 * try {
 *   mergeSettingsTopLevel({ statusLine: { command: "a" } }, { statusLine: { command: "b" } });
 * } catch (error) {
 *   if (error instanceof MergeCollisionError) console.error(error.message);
 *   else throw error;
 * }
 * ```
 */
export class MergeCollisionError extends Error {
  override readonly name = "MergeCollisionError";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Structural equality over parsed JSON: leaves by `Object.is`, arrays by
 * length and per-index recursion, plain objects by the same key set (in any
 * order) and per-key recursion. Unlike comparing `JSON.stringify` output, two
 * objects whose keys were merely inserted in a different order are equal --
 * which is what separates an idempotent re-merge from a real collision.
 *
 * @example
 * ```ts
 * import { jsonEqual } from "./merge-json.js";
 *
 * jsonEqual({ a: 1, b: [2] }, { b: [2], a: 1 }); // true
 * jsonEqual([1, 2], [2, 1]); // false
 * ```
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => jsonEqual(item, b[index]))
    );
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a);
    return (
      aKeys.length === Object.keys(b).length &&
      aKeys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]))
    );
  }
  return Object.is(a, b);
}

/**
 * Key names {@link isPrototypeSensitiveKey} matches and {@link assertSafeKey}
 * rejects. A three-name denylist is complete here, not an allowlist, because
 * every key comes from a caller fragment merged onto a plain object, where
 * `__proto__` is the only key with special setter behaviour; `constructor`
 * and `prototype` are defence in depth.
 */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * True when `key` is exactly `__proto__`, `constructor` or `prototype` -- the
 * names every merge in this module refuses to take from a caller fragment.
 * This is the single source of truth for that list: `packs.ts`'s `loadPack`
 * calls it to reject such a key in a pack's wiring before either CLI mode
 * writes anything, and this module's own merges check the same list again at
 * merge time as defence in depth. The match is exact and case-sensitive.
 *
 * @example
 * ```ts
 * import { isPrototypeSensitiveKey } from "./merge-json.js";
 *
 * isPrototypeSensitiveKey("__proto__"); // true
 * isPrototypeSensitiveKey("statusLine"); // false
 * ```
 */
export function isPrototypeSensitiveKey(key: string): boolean {
  return PROTOTYPE_KEYS.has(key);
}

/**
 * Throws when `key` (taken from a caller fragment) is one of the
 * prototype-sensitive names {@link isPrototypeSensitiveKey} matches. `context`
 * names the merge in the error message.
 *
 * Only `__proto__` is actually exploitable here: on a plain object,
 * `obj["__proto__"] = v` invokes the inherited setter, swapping that one
 * object's prototype rather than storing an own key, so the value is silently
 * dropped by `JSON.stringify` (the shape CWE-1321 catalogues, though nothing
 * global is polluted). `constructor` and `prototype` assign as ordinary own
 * keys on a plain object; they are rejected anyway as cheap defence in depth,
 * since no shipped pack uses either name.
 */
function assertSafeKey(key: string, context: string): void {
  if (isPrototypeSensitiveKey(key)) {
    throw new Error(
      `${context} merge: refusing prototype-sensitive key "${key}"`,
    );
  }
}

interface SettingsHookCommand {
  type: string;
  command: string;
  /**
   * Exec-form arguments (Claude Code runs `command` with these, no shell).
   * Absent for a shell-form hook, whose whole command line is `command`.
   */
  args?: string[];
  if?: string;
  timeout?: number;
  /** Hook failure policy (Claude Code 2.1.295+); defaults to `"continue"`. */
  onFailure?: "continue" | "block";
}

interface SettingsHookEntry {
  matcher?: string;
  hooks: SettingsHookCommand[];
}

export type SettingsHooksFragment = Record<string, SettingsHookEntry[]>;

/** The fields that identify one hook registration: `command` plus exec-form `args`. */
interface HookIdentity {
  readonly command: string;
  readonly args?: readonly string[];
}

/** A hook's own `args`, or `undefined` when it has none. */
function ownArgs(hook: Record<string, unknown>): unknown {
  return Object.hasOwn(hook, "args") ? hook["args"] : undefined;
}

/**
 * Whether a parsed hook registration's exec-form `args` has a shape
 * {@link isSameHook} and {@link hookIdentityLabel} can read: no own `args`
 * key, or an array of strings. For validating untrusted wiring before it is
 * treated as a {@link SettingsHooksFragment}.
 *
 * @example
 * ```ts
 * import { hasWellFormedHookArgs } from "./merge-json.js";
 *
 * hasWellFormedHookArgs({ command: "node" }); // true
 * hasWellFormedHookArgs({ command: "node", args: ["a.mjs"] }); // true
 * hasWellFormedHookArgs({ command: "node", args: "a.mjs" }); // false
 * ```
 */
export function hasWellFormedHookArgs(hook: Record<string, unknown>): boolean {
  const args = ownArgs(hook);
  return (
    args === undefined ||
    (Array.isArray(args) &&
      (args as readonly unknown[]).every((arg) => typeof arg === "string"))
  );
}

/**
 * Whether `candidate` (a parsed hook registration of any shape) has the same
 * identity as `hook`: an equal `command` and equal exec-form `args`. A hook
 * without `args` and one with them (even an empty array) are different
 * identities, and `args` compare element-wise. A shell-form hook and an
 * exec-form hook running the same file are never equated.
 *
 * @example
 * ```ts
 * import { isSameHook } from "./merge-json.js";
 *
 * isSameHook({ command: "node", args: ["a.mjs"] }, { command: "node", args: ["a.mjs"] }); // true
 * isSameHook({ command: "node", args: ["a.mjs"] }, { command: "node", args: ["b.mjs"] }); // false
 * isSameHook({ command: "node" }, { command: "node", args: [] }); // false
 * ```
 */
export function isSameHook(candidate: unknown, hook: HookIdentity): boolean {
  if (!isRecord(candidate) || candidate["command"] !== hook.command) {
    return false;
  }
  const args = ownArgs(candidate);
  if (hook.args === undefined) return args === undefined;
  const expected = hook.args;
  return (
    Array.isArray(args) &&
    args.length === expected.length &&
    (args as readonly unknown[]).every((arg, i) => arg === expected[i])
  );
}

/**
 * A hook's identity as one readable line: `command`, then each exec-form
 * `args` element, joined with single spaces. For messages and keys only --
 * compare identities with {@link isSameHook}, since the label of a
 * shell-form `"node a.mjs"` equals that of `node` with `args: ["a.mjs"]`.
 *
 * @example
 * ```ts
 * import { hookIdentityLabel } from "./merge-json.js";
 *
 * hookIdentityLabel({ command: "node", args: ["${CLAUDE_PROJECT_DIR}/.claude/hooks/a.mjs"] });
 * // "node ${CLAUDE_PROJECT_DIR}/.claude/hooks/a.mjs"
 * ```
 */
export function hookIdentityLabel(hook: HookIdentity): string {
  return [hook.command, ...(hook.args ?? [])].join(" ");
}

/**
 * Merges a pack's `.claude/settings.json` hook fragment into an existing
 * settings object. Per event, an entry is matched by `matcher` (both absent
 * counts as a match -- e.g. `PreCompact`, which has none); within a matched
 * entry, only `hooks` not already present are appended, a hook being
 * identified by its `command` plus its exec-form `args` ({@link isSameHook}:
 * absent `args` differ from present ones, and `args` compare element-wise),
 * so exec-form hooks that all run `node` stay distinct. A hook with the same
 * identity but different other fields (`if`, `timeout`, `onFailure`, `type`)
 * is a hard {@link MergeCollisionError} naming the hook by command and args,
 * never a silent overwrite. A shell-form project hook and an exec-form pack
 * hook for the same file are different identities: both are kept. An event name of `__proto__`, `constructor` or
 * `prototype` throws: the check runs per key inside the loop, before that
 * key is read or written, and nothing escapes the failed merge -- `existing`
 * is never mutated and no partial result is returned.
 */
export function mergeSettingsHooks(
  existing: unknown,
  fragment: SettingsHooksFragment,
): Record<string, unknown> {
  const settings: Record<string, unknown> = isRecord(existing)
    ? { ...existing }
    : {};
  const existingHooks = settings["hooks"];
  const hooks: Record<string, SettingsHookEntry[]> = isRecord(existingHooks)
    ? { ...(existingHooks as Record<string, SettingsHookEntry[]>) }
    : {};

  for (const [event, entries] of Object.entries(fragment)) {
    assertSafeKey(event, "settings.json hooks");
    const existingEntries = Array.isArray(hooks[event])
      ? [...hooks[event]]
      : [];

    for (const entry of entries) {
      const matchIndex = existingEntries.findIndex(
        (candidate) =>
          (candidate.matcher ?? undefined) === (entry.matcher ?? undefined),
      );

      if (matchIndex === -1) {
        existingEntries.push(entry);
        continue;
      }

      const matched = existingEntries[matchIndex];
      if (matched === undefined) {
        continue;
      }
      const mergedHooks = [...matched.hooks];

      for (const hookCmd of entry.hooks) {
        const duplicate = mergedHooks.find((candidate) =>
          isSameHook(candidate, hookCmd),
        );
        if (duplicate) {
          if (!jsonEqual(duplicate, hookCmd)) {
            throw new MergeCollisionError(
              `settings.json merge collision: "${event}" (matcher ${JSON.stringify(entry.matcher)}) already has a hook for "${hookIdentityLabel(hookCmd)}" with different config`,
            );
          }
          continue; // Identical entry already present -- idempotent no-op.
        }
        mergedHooks.push(hookCmd);
      }

      existingEntries[matchIndex] = { ...matched, hooks: mergedHooks };
    }

    hooks[event] = existingEntries;
  }

  return { ...settings, hooks };
}

export type SettingsTopLevelFragment = Record<string, unknown>;

/**
 * Merges a pack's top-level `.claude/settings.json` keys (such as
 * `statusLine` -- settings that are not hook registrations) into an
 * existing settings object. Disjoint from `mergeSettingsHooks`, which owns the
 * `hooks` block: a fragment key of `hooks` is rejected outright rather than
 * silently clobbering it. A key not yet present is appended; one already
 * present with an identical value is a no-op; one present with a different
 * value is a hard collision, never a silent overwrite -- an adopted project's
 * own `statusLine` is the user's to replace deliberately. A fragment key of
 * `__proto__`, `constructor` or `prototype` throws: the check runs per key
 * inside the loop, before that key is read or written, and nothing escapes the
 * failed merge -- `existing` is never mutated and no partial result is
 * returned.
 */
export function mergeSettingsTopLevel(
  existing: unknown,
  fragment: SettingsTopLevelFragment,
): Record<string, unknown> {
  const settings: Record<string, unknown> = isRecord(existing)
    ? { ...existing }
    : {};

  for (const [key, value] of Object.entries(fragment)) {
    assertSafeKey(key, "settings.json");
    if (key === "hooks") {
      throw new Error(
        'settings.json merge: "hooks" is owned by mergeSettingsHooks and cannot be set as a top-level key',
      );
    }
    if (!Object.hasOwn(settings, key)) {
      settings[key] = value;
      continue;
    }
    if (!jsonEqual(settings[key], value)) {
      throw new MergeCollisionError(
        `settings.json merge collision: "${key}" is already set with a different value`,
      );
    }
    // Identical value already present -- idempotent no-op.
  }

  return settings;
}

interface ScriptCollision {
  name: string;
  existing: string;
  incoming: string;
}

export interface MergePackageScriptsResult {
  scripts: Record<string, string>;
  collisions: ScriptCollision[];
}

/**
 * Merges a pack's `package.json` script additions into the existing
 * `scripts` block. Never overwrites a differing existing script -- the
 * collision is returned for the caller to report, consistent with adopt
 * mode's "report, then the user decides per conflict" policy. An addition
 * named `__proto__`, `constructor` or `prototype` is not a collision: it
 * throws. The check runs per key inside the loop, before that key is read or
 * written, and nothing escapes the failed merge -- `existing` is never mutated
 * and no partial result is returned.
 */
export function mergePackageScripts(
  existing: Record<string, string> | undefined,
  additions: Record<string, string>,
): MergePackageScriptsResult {
  const scripts = { ...(existing ?? {}) };
  const collisions: ScriptCollision[] = [];

  for (const [name, cmd] of Object.entries(additions)) {
    assertSafeKey(name, "package.json scripts");
    // Object.hasOwn, not `scripts[name] !== undefined`: bracket access walks
    // the prototype chain, so an addition named `toString`/`valueOf`
    // would otherwise "collide" with an inherited Object.prototype member.
    const currentValue = Object.hasOwn(scripts, name)
      ? scripts[name]
      : undefined;
    if (currentValue !== undefined) {
      if (currentValue !== cmd) {
        collisions.push({ name, existing: currentValue, incoming: cmd });
      }
      continue; // Either identical (no-op) or a collision already recorded.
    }
    scripts[name] = cmd;
  }

  return { scripts, collisions };
}

export interface VerifyStepAddition {
  id: string;
  group: string;
  name: string;
  cmd: string[];
}

/**
 * Merges a pack's verify-step additions into an existing step array
 * (`bin/lib/verify-steps.packs.json`'s parsed contents). Append-by-`id`,
 * idempotent; a same-`id`-different-content collision is a hard error.
 */
export function mergeVerifySteps(
  existing: unknown,
  additions: VerifyStepAddition[],
): VerifyStepAddition[] {
  const current: VerifyStepAddition[] = Array.isArray(existing)
    ? [...(existing as VerifyStepAddition[])]
    : [];

  for (const step of additions) {
    const existingIndex = current.findIndex(
      (candidate) => candidate.id === step.id,
    );
    if (existingIndex === -1) {
      current.push(step);
      continue;
    }
    const existingStep = current[existingIndex];
    if (!jsonEqual(existingStep, step)) {
      throw new MergeCollisionError(
        `verify-steps.packs.json merge collision: step "${step.id}" is already registered with different config`,
      );
    }
    // Identical entry already present -- idempotent no-op.
  }

  return current;
}
