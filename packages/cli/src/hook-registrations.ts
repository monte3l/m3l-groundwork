// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Hook registrations in a `.claude/settings.json` text: whether it still
 * runs a hook file, and the text without the handlers that run given files.
 * Handlers are matched by their `command` and `args` against the hook's
 * project path. Pure: reads and writes nothing.
 */
import { isRecord, jsonEqual } from "./merge-json.js";

/**
 * A path as the settings compare it: backslashes read as `/`.
 *
 * @example
 * ```ts
 * import { slashed } from "./hook-registrations.js";
 *
 * slashed(".claude\\hooks\\a.mjs"); // ".claude/hooks/a.mjs"
 * ```
 */
export function slashed(text: string): string {
  return text.replaceAll("\\", "/");
}

/**
 * `text` with every regular-expression metacharacter escaped.
 *
 * @example
 * ```ts
 * import { escapeRegExp } from "./hook-registrations.js";
 *
 * new RegExp(escapeRegExp("a.mjs"), "u").test("a.mjs"); // true
 * ```
 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Matches `path` as a whole path: not preceded or followed by a file-name
 * character.
 *
 * @example
 * ```ts
 * import { wholePath } from "./hook-registrations.js";
 *
 * wholePath(".claude/hooks/a.mjs").test(".claude/hooks/a.mjs.bak"); // false
 * ```
 */
export function wholePath(path: string): RegExp {
  return new RegExp(`(?<![\\w.-])${escapeRegExp(path)}(?![\\w.-])`, "u");
}

/** `text` parsed, when it is a JSON object. */
function parseObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Not JSON: the callers treat it as settings with no hooks.
    return undefined;
  }
  return isRecord(value) ? value : undefined;
}

/** Whether a parsed hook handler names `pattern`'s path in its `command` or an `args` string. */
function handlerNames(handler: unknown, pattern: RegExp): boolean {
  if (!isRecord(handler)) return false;
  const command = handler["command"];
  if (typeof command === "string" && pattern.test(slashed(command))) {
    return true;
  }
  const args = handler["args"];
  return (
    Array.isArray(args) &&
    (args as readonly unknown[]).some(
      (arg) => typeof arg === "string" && pattern.test(slashed(arg)),
    )
  );
}

/** The handlers of `hooks[event]` under groups whose matcher is `matcher`. */
function handlersUnder(
  hooks: Record<string, unknown> | undefined,
  event: string,
  matcher: unknown,
): unknown[] {
  const groups = hooks === undefined ? undefined : hooks[event];
  if (!Array.isArray(groups)) return [];
  return (groups as readonly unknown[]).flatMap((group) =>
    isRecord(group) &&
    group["matcher"] === matcher &&
    Array.isArray(group["hooks"])
      ? (group["hooks"] as unknown[])
      : [],
  );
}

/** The `hooks` object of parsed settings, when it is one. */
function hooksOf(
  settings: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const hooks = settings?.["hooks"];
  return isRecord(hooks) ? hooks : undefined;
}

/**
 * `settingsText` without the hook handlers that name a path of `removed`
 * (project paths) in their `command` or an `args` string, as a whole path.
 * With `baseText`, a handler goes only when `baseText` has a deep-equal
 * handler under the same event and matcher, so an owner's customised
 * registration stays; without it, every naming handler goes. A group, an
 * event and `hooks` emptied by the removal are dropped. Text that is not a
 * JSON object, or from which nothing was removed, is returned unchanged;
 * otherwise the result is `JSON.stringify(value, null, 2)` plus a newline.
 *
 * @example
 * ```ts
 * import { stripHookRegistrations } from "./hook-registrations.js";
 *
 * const text = stripHookRegistrations(settingsText, new Set([".claude/hooks/guard-js-extension.mjs"]));
 * ```
 */
export function stripHookRegistrations(
  settingsText: string,
  removed: ReadonlySet<string>,
  baseText?: string,
): string {
  const settings = parseObject(settingsText);
  const hooks = hooksOf(settings);
  if (settings === undefined || hooks === undefined || removed.size === 0) {
    return settingsText;
  }
  const patterns = [...removed].map(wholePath);
  const baseHooks =
    baseText === undefined ? undefined : hooksOf(parseObject(baseText));
  const goes = (handler: unknown, event: string, matcher: unknown): boolean =>
    patterns.some((pattern) => handlerNames(handler, pattern)) &&
    (baseText === undefined ||
      handlersUnder(baseHooks, event, matcher).some((candidate) =>
        jsonEqual(candidate, handler),
      ));

  let changed = false;
  const nextHooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) {
      nextHooks[event] = groups;
      continue;
    }
    let eventChanged = false;
    const nextGroups: unknown[] = [];
    for (const group of groups as readonly unknown[]) {
      const handlers = isRecord(group) ? group["hooks"] : undefined;
      if (!isRecord(group) || !Array.isArray(handlers)) {
        nextGroups.push(group);
        continue;
      }
      const kept = (handlers as readonly unknown[]).filter(
        (handler) => !goes(handler, event, group["matcher"]),
      );
      if (kept.length === handlers.length) {
        nextGroups.push(group);
        continue;
      }
      eventChanged = true;
      if (kept.length > 0) nextGroups.push({ ...group, hooks: kept });
    }
    changed ||= eventChanged;
    if (!eventChanged || nextGroups.length > 0) nextHooks[event] = nextGroups;
  }
  if (!changed) return settingsText;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (key !== "hooks") next[key] = value;
    else if (Object.keys(nextHooks).length > 0) next[key] = nextHooks;
  }
  return `${JSON.stringify(next, null, 2)}\n`;
}

/**
 * Whether `settingsText` registers the hook at `path` (a project path): some
 * handler under `hooks` names it in its `command` or an `args` string, as a
 * whole path (backslashes read as slashes; a longer file name is not the
 * hook). False for text that is not a JSON object or has no `hooks` object.
 *
 * @example
 * ```ts
 * import { registersHook } from "./hook-registrations.js";
 *
 * const text = '{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"node","args":[".claude/hooks/inject-decision-gate.mjs"]}]}]}}';
 * registersHook(text, ".claude/hooks/inject-decision-gate.mjs"); // true
 * ```
 */
export function registersHook(settingsText: string, path: string): boolean {
  const hooks = hooksOf(parseObject(settingsText));
  if (hooks === undefined) return false;
  const pattern = wholePath(path);
  return Object.values(hooks).some(
    (groups) =>
      Array.isArray(groups) &&
      (groups as readonly unknown[]).some(
        (group) =>
          isRecord(group) &&
          Array.isArray(group["hooks"]) &&
          (group["hooks"] as readonly unknown[]).some((handler) =>
            handlerNames(handler, pattern),
          ),
      ),
  );
}
