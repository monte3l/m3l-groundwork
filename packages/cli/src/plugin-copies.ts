// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Which of a 1.x project's own copies of the groundwork plugin's files (the
 * nine guard hooks, their three helpers and the `/customize` skill) an update
 * keeps, and which it removes now that the plugin ships them. Also the two
 * `.claude/settings.json` helpers that drop or detect a hook's registration.
 * Reads the project, writes nothing.
 */
import { readdirSync, readFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { basename, join } from "node:path";
import { CUSTOMIZE_SKILL_FILE_NAMES } from "./customize-paths.js";
import { escapeRegExp, slashed, wholePath } from "./hook-registrations.js";
import type { Lock, LockFile } from "./lock.js";
import { isRecord } from "./merge-json.js";
import { sha256Hex } from "./pack-installation.js";
import type { LedgerEntry } from "./pack-installation.js";
import { pluginDir } from "./plugin.js";
import { projectEntry } from "./project-entry.js";
import { errnoCode } from "./survey/internal/read-guard.js";
import type { FileSource } from "./theirs-tree.js";

// The settings readers live in `hook-registrations.ts`; re-exported here
// because this module's tests import them from it.
export { registersHook, stripHookRegistrations } from "./hook-registrations.js";

/**
 * The nine guard hooks the groundwork plugin ships, by file name. A 1.x
 * project holds them under `.claude/hooks/`.
 *
 * @example
 * ```ts
 * import { GUARD_HOOKS } from "./plugin-copies.js";
 *
 * const paths = GUARD_HOOKS.map((name) => `.claude/hooks/${name}`);
 * ```
 */
export const GUARD_HOOKS: readonly string[] = [
  "guard-branch-isolation.mjs",
  "guard-double-background.mjs",
  "guard-git-push-signed.mjs",
  "guard-hub-src-writes.mjs",
  "guard-js-extension.mjs",
  "guard-no-commonjs.mjs",
  "guard-protected-paths.mjs",
  "guard-readonly-bash.mjs",
  "guard-secret-writes.mjs",
];

/**
 * The helpers the guards import: each one's project path, and its path
 * inside the plugin's `hooks/` payload.
 *
 * @example
 * ```ts
 * import { GUARD_HELPERS } from "./plugin-copies.js";
 *
 * for (const helper of GUARD_HELPERS) console.log(helper.path, "<-", helper.payload);
 * ```
 */
export const GUARD_HELPERS: readonly {
  readonly path: string;
  readonly payload: string;
}[] = [
  {
    path: ".claude/hooks/lib/agent-roster.mjs",
    payload: "lib/agent-roster.mjs",
  },
  {
    path: ".claude/hooks/lib/hook-context.mjs",
    payload: "lib/hook-context.mjs",
  },
  { path: "bin/lib/signed-range.mjs", payload: "lib/signed-range.mjs" },
];

/**
 * The decision gate hook, a baseline file before 2.0.0 and now the
 * harness-extras pack's.
 *
 * @example
 * ```ts
 * import { DECISION_GATE_HOOK_PATH } from "./plugin-copies.js";
 *
 * console.log(DECISION_GATE_HOOK_PATH); // ".claude/hooks/inject-decision-gate.mjs"
 * ```
 */
export const DECISION_GATE_HOOK_PATH = ".claude/hooks/inject-decision-gate.mjs";

/**
 * What {@link planPluginCopies} decided. `keptHooks` holds the kept guards
 * (sorted by path) with their source and the first reason that keeps each;
 * `keptHelpers` the helper paths kept (sorted); `removedHooks` the guards and
 * then the helpers an update deletes (each group sorted); `keptSkill` the
 * reason the `/customize` copy stays, or `undefined` when it does not;
 * `removesSkill` whether the update deletes it; `keepsDecisionGate` whether
 * an edited baseline copy of the decision gate stays.
 *
 * @example
 * ```ts
 * const copies: PluginCopies = {
 *   confirmed: false,
 *   keptHooks: [],
 *   keptHelpers: [],
 *   removedHooks: [],
 *   keptSkill: undefined,
 *   removesSkill: false,
 *   keepsDecisionGate: false,
 * };
 * ```
 */
export interface PluginCopies {
  readonly confirmed: boolean;
  readonly keptHooks: readonly {
    readonly path: string;
    readonly source: FileSource;
    readonly reason: string;
  }[];
  readonly keptHelpers: readonly string[];
  readonly removedHooks: readonly string[];
  readonly keptSkill: string | undefined;
  readonly removesSkill: boolean;
  readonly keepsDecisionGate: boolean;
}

/**
 * {@link planPluginCopies}'s input: the project, its lock and ledger,
 * whether the owner confirmed the plugin is installed, and optionally
 * `keepHooks` (true when `.claude/settings.json` cannot drop the guards'
 * registrations) and the plugin's hooks payload directory (default
 * `<pluginDir()>/hooks`).
 *
 * @example
 * ```ts
 * const input: PluginCopiesInput = {
 *   targetDir: "/work/app",
 *   lock: undefined,
 *   ledger: [],
 *   confirmed: false,
 * };
 * ```
 */
export interface PluginCopiesInput {
  readonly targetDir: string;
  readonly lock: Lock | undefined;
  readonly ledger: readonly LedgerEntry[];
  readonly confirmed: boolean;
  /** True when settings.json cannot drop the registrations. */
  readonly keepHooks?: boolean | undefined;
  readonly pluginHooksDir?: string | undefined;
}

const LOCK_PATH = ".groundwork/groundwork.lock.json";
const SETTINGS_LOCAL = ".claude/settings.local.json";
const SKILL_DIR = ".claude/skills/customize";
const HOOKS_DIR = ".claude/hooks";

const NOT_CONFIRMED = "the groundwork plugin is not confirmed as installed";
const NOT_RECORDED = `not recorded in ${LOCK_PATH}`;
const EDITED = "edited since it was installed";
const SKIPPED = "the lock skips it";
const LOCAL_REGISTERS = `${SETTINGS_LOCAL} registers it`;
const CANNOT_DROP = ".claude/settings.json could not drop its registration";

/** What the rules need to know about the project, read once. */
interface Facts {
  readonly input: PluginCopiesInput;
  readonly records: ReadonlyMap<string, LockFile>;
  readonly skip: ReadonlySet<string>;
  readonly localSettings: LocalSettings;
}

/**
 * `.claude/settings.local.json` as far as the rules need it: every string in
 * it (keys and values, backslashes read as `/`), or why it could not be
 * checked. An absent file holds no string.
 */
type LocalSettings =
  | { readonly kind: "strings"; readonly values: readonly string[] }
  | { readonly kind: "unchecked"; readonly reason: string };

/** Every key and string value in a parsed JSON value, walked without recursion. */
function jsonStrings(root: unknown): string[] {
  const strings: string[] = [];
  const stack: unknown[] = [root];
  for (
    let value = stack.pop();
    stack.length > 0 || value !== undefined;
    value = stack.pop()
  ) {
    if (typeof value === "string") strings.push(slashed(value));
    else if (Array.isArray(value)) {
      // One push per item: spreading a huge array overflows the call stack.
      for (const item of value as unknown[]) stack.push(item);
    } else if (isRecord(value)) {
      for (const [key, item] of Object.entries(value)) {
        strings.push(slashed(key));
        stack.push(item);
      }
    }
  }
  return strings;
}

/** Reads `.claude/settings.local.json` without following a symlink. */
function readLocalSettings(targetDir: string): LocalSettings {
  const entry = projectEntry(targetDir, SETTINGS_LOCAL);
  const unchecked = (reason: string): LocalSettings => ({
    kind: "unchecked",
    reason,
  });
  switch (entry.kind) {
    case "absent":
      return { kind: "strings", values: [] };
    case "file":
      break;
    case "symlink":
      return unchecked("it is a symlink, not followed");
    case "behind-symlink":
      return unchecked("it is behind a symlinked directory, not followed");
    case "directory":
    case "other":
      return unchecked("it is not a regular file");
    case "unreadable":
      return unchecked(`it could not be read (${entry.code})`);
    default: {
      const exhaustive: never = entry;
      throw new Error(`unhandled entry kind ${String(exhaustive)}`);
    }
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      readFileSync(join(targetDir, SETTINGS_LOCAL)),
    );
  } catch (error) {
    return unchecked(
      error instanceof TypeError
        ? "it is not UTF-8 text"
        : `it could not be read (${errnoCode(error) ?? "unknown error"})`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The reason names the defect; the parser's message could quote content.
    return unchecked("it is not valid JSON");
  }
  return isRecord(value)
    ? { kind: "strings", values: jsonStrings(value) }
    : unchecked("it is not a JSON object");
}

/** The pack the ledger lists `path` under, if any. */
function ledgerPack(
  ledger: readonly LedgerEntry[],
  path: string,
): string | undefined {
  return ledger.find((entry) => entry.files?.includes(path) === true)?.name;
}

function asFileSource(source: string): FileSource {
  if (source === "core" || source === "skill") return source;
  if (source.startsWith("pack:")) return source as `pack:${string}`;
  return "core";
}

/**
 * The project's copy at `path` against the recorded `sha256`: `same` only for
 * a regular file whose bytes hash to it, `unreadable` for a regular file that
 * cannot be read, `edited` otherwise.
 */
function copyState(
  targetDir: string,
  path: string,
  sha256: string | null,
): "same" | "edited" | "unreadable" {
  if (sha256 === null || projectEntry(targetDir, path).kind !== "file") {
    return "edited";
  }
  try {
    return sha256Hex(readFileSync(join(targetDir, path))) === sha256
      ? "same"
      : "edited";
  } catch {
    // An unreadable copy cannot be proved unedited, so it stays: keeping a
    // file is the safe verdict, and the update reports it as kept.
    return "unreadable";
  }
}

/** Whether the project's file at `path` is a regular file whose bytes hash to `sha256`. */
function unedited(
  targetDir: string,
  path: string,
  sha256: string | null,
): boolean {
  return copyState(targetDir, path, sha256) === "same";
}

/**
 * The first reason the copy at `path` stays, or `undefined` when it is
 * removable. `expected` is the lock source a removable copy has.
 */
function keepReason(
  facts: Facts,
  path: string,
  expected: "core" | "skill",
  isHook: boolean,
): string | undefined {
  const { input } = facts;
  if (!input.confirmed) return NOT_CONFIRMED;
  // A pack the ledger says owns the path wins over any lock record.
  const pack = ledgerPack(input.ledger, path);
  if (pack !== undefined) return `installed by pack "${pack}"`;
  const record = facts.records.get(path);
  if (record === undefined) return NOT_RECORDED;
  if (record.source.startsWith("pack:")) {
    return `installed by pack "${record.source.slice("pack:".length)}"`;
  }
  if (record.source !== expected) return NOT_RECORDED;
  if (record.status !== "installed") return EDITED;
  const state = copyState(input.targetDir, path, record.baseSha256);
  if (state === "unreadable") return "could not be read";
  if (state === "edited") return EDITED;
  if (facts.skip.has(path)) return SKIPPED;
  if (!isHook) return undefined;
  // Only hooks are registered in settings.local.json; the skill is not.
  const local = facts.localSettings;
  if (local.kind === "unchecked") {
    return `${SETTINGS_LOCAL} could not be checked (${local.reason})`;
  }
  const pattern = wholePath(path);
  if (local.values.some((value) => pattern.test(value))) {
    return LOCAL_REGISTERS;
  }
  if (input.keepHooks === true) return CANNOT_DROP;
  return undefined;
}

/** A kept guard's source: the lock record's, else the listing pack's, else `core`. */
function guardSource(facts: Facts, path: string): FileSource {
  const record = facts.records.get(path);
  if (record !== undefined) return asFileSource(record.source);
  const pack = ledgerPack(facts.input.ledger, path);
  return pack === undefined ? "core" : `pack:${pack}`;
}

/** The base names of the relative modules `text` imports, statically or dynamically. */
function importedNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(
    /\b(?:from|import)\s*\(?\s*["']([^"']+)["']/gu,
  )) {
    const specifier = match[1];
    if (specifier !== undefined) names.add(basename(specifier));
  }
  return names;
}

function readPayload(hooksDir: string, rel: string): string {
  const from = join(hooksDir, rel);
  try {
    return readFileSync(from, "utf8");
  } catch (cause) {
    throw new Error(
      `could not read the groundwork plugin's hooks payload: ${from}`,
      { cause },
    );
  }
}

/** The helper paths the kept guards' payloads import, followed through the helpers. */
function neededHelpers(
  hooksDir: string,
  keptGuards: readonly string[],
): Set<string> {
  const needed = new Set<string>();
  const queue = keptGuards.map((name) => readPayload(hooksDir, name));
  for (let text = queue.pop(); text !== undefined; text = queue.pop()) {
    const names = importedNames(text);
    for (const helper of GUARD_HELPERS) {
      if (needed.has(helper.path) || !names.has(basename(helper.payload))) {
        continue;
      }
      needed.add(helper.path);
      queue.push(readPayload(hooksDir, helper.payload));
    }
  }
  return needed;
}

/** The project scripts, with their text, and the first entry the walk could not check. */
interface Scan {
  readonly scripts: ReadonlyMap<string, string>;
  readonly unchecked: string | undefined;
}

/** What an unconfirmed plan uses: it keeps every copy, so it walks nothing. */
const NO_SCAN: Scan = { scripts: new Map(), unchecked: undefined };

const isScript = (name: string): boolean =>
  name.endsWith(".mjs") || name.endsWith(".js");

/**
 * Every project script: a `.mjs`/`.js` regular file anywhere under
 * `.claude/hooks/` or directly under `bin/` or `bin/lib/`, never reached
 * through a symlink, with its text. `unchecked` is the first project path
 * (sorted) the walk could not check: a symlinked or unlistable directory, a
 * symlink below `.claude/hooks/`, or a script entry that is not a regular
 * file or cannot be read. The guards' and helpers' own copies never count
 * there: their own rule already keeps such a copy.
 */
function scanScripts(targetDir: string): Scan {
  const own = new Set([
    ...GUARD_HOOKS.map((name) => `${HOOKS_DIR}/${name}`),
    ...GUARD_HELPERS.map(({ path }) => path),
  ]);
  const scripts = new Map<string, string>();
  const unchecked: string[] = [];
  const doubt = (path: string): void => {
    if (!own.has(path)) unchecked.push(path);
  };
  const queue = [
    { dir: HOOKS_DIR, deep: true },
    { dir: "bin", deep: false },
    { dir: "bin/lib", deep: false },
  ];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const { dir, deep } = next;
    const { kind } = projectEntry(targetDir, dir);
    if (kind === "absent" || kind === "file" || kind === "other") continue;
    let entries: Dirent[] = [];
    try {
      if (kind === "directory") {
        entries = readdirSync(join(targetDir, dir), { withFileTypes: true });
      } else unchecked.push(dir);
    } catch {
      // A directory that cannot be listed may hold a script using a copy.
      unchecked.push(dir);
    }
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (deep && entry.isDirectory() && !isScript(entry.name)) {
        queue.push({ dir: path, deep });
      } else if (deep && entry.isSymbolicLink()) doubt(path);
      else if (!isScript(entry.name)) continue;
      else if (!entry.isFile()) doubt(path);
      else {
        try {
          scripts.set(path, readFileSync(join(targetDir, path), "utf8"));
        } catch {
          // An unreadable script may use a copy: the scan is incomplete.
          doubt(path);
        }
      }
    }
  }
  return { scripts, unchecked: unchecked.sort()[0] };
}

/** Whether a line is wholly a comment: it starts with `//` or `*`, or is a `/*` line with no code after its closing `*\/`. */
function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.startsWith("//")) return true;
  const opens = trimmed.startsWith("/*");
  if (!opens && !trimmed.startsWith("*")) return false;
  // Text after a closing `*/` on the line is code, so the line stays.
  const end = trimmed.indexOf("*/", opens ? 2 : 0);
  return end === -1 || trimmed.slice(end + 2).trim() === "";
}

/**
 * `text` without its whole-line comments. A line filter with no quote state,
 * so nothing can get out of step; a quoted name in a trailing comment is kept
 * and so counts as a use, which keeps the copy: the safe side.
 */
function withoutComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !isCommentLine(line))
    .join("\n");
}

/**
 * Whether `text` uses the file `name`: imports it, names it after a `/` or
 * `\` as a whole file name wherever it stands, or holds it bare and alone in
 * single, double or backtick quotes. A bare name inside a longer message
 * does not count, and neither do whole-line comments.
 */
function usesFile(text: string, name: string): boolean {
  const code = withoutComments(text);
  if (importedNames(code).has(name)) return true;
  const file = escapeRegExp(name);
  return new RegExp(`[/\\\\]${file}(?![\\w.-])|(["'\`])${file}\\1`, "u").test(
    code,
  );
}

/** The helpers an update keeps and removes, given the guards it keeps and removes. */
function planHelpers(
  facts: Facts,
  keptGuards: readonly string[],
  removedGuards: readonly string[],
  scan: Scan,
): { kept: string[]; removed: string[] } {
  const { targetDir } = facts.input;
  const hooksDir = facts.input.pluginHooksDir ?? join(pluginDir(), "hooks");
  const needed = neededHelpers(hooksDir, keptGuards);
  const kept = new Set<string>(needed);
  const candidates = new Set<string>();
  for (const helper of GUARD_HELPERS) {
    if (kept.has(helper.path)) continue;
    if (projectEntry(targetDir, helper.path).kind === "absent") continue;
    if (
      scan.unchecked === undefined &&
      keepReason(facts, helper.path, "core", true) === undefined
    ) {
      candidates.add(helper.path);
    } else {
      kept.add(helper.path);
    }
  }
  const { scripts } = scan;
  const removedGuardSet = new Set(removedGuards);
  // A helper named by a script that stays stays too; repeat until no
  // candidate is newly kept, since a kept helper can name another.
  for (let changed = true; changed;) {
    changed = false;
    for (const path of candidates) {
      const name = basename(path);
      const named = [...scripts].some(
        ([script, text]) =>
          script !== path &&
          !removedGuardSet.has(script) &&
          !candidates.has(script) &&
          text.includes(name),
      );
      if (named) {
        candidates.delete(path);
        kept.add(path);
        changed = true;
      }
    }
  }
  return { kept: [...kept].sort(), removed: [...candidates].sort() };
}

/** The `/customize` copy's verdict. */
function planSkill(facts: Facts): {
  keptSkill: string | undefined;
  removesSkill: boolean;
} {
  const { targetDir } = facts.input;
  if (projectEntry(targetDir, `${SKILL_DIR}/SKILL.md`).kind === "absent") {
    return { keptSkill: undefined, removesSkill: false };
  }
  for (const name of CUSTOMIZE_SKILL_FILE_NAMES) {
    const path = `${SKILL_DIR}/${name}`;
    if (projectEntry(targetDir, path).kind === "absent") continue;
    const reason = keepReason(facts, path, "skill", false);
    if (reason !== undefined) return { keptSkill: reason, removesSkill: false };
  }
  return { keptSkill: undefined, removesSkill: true };
}

/** Whether an edited baseline copy of the decision gate stays. */
function keepsDecisionGate(facts: Facts): boolean {
  const { targetDir, ledger } = facts.input;
  const record = facts.records.get(DECISION_GATE_HOOK_PATH);
  if (
    record?.source !== "core" ||
    ledger.some((entry) => entry.name === "harness-extras") ||
    projectEntry(targetDir, DECISION_GATE_HOOK_PATH).kind === "absent"
  ) {
    return false;
  }
  return (
    record.status !== "installed" ||
    !unedited(targetDir, DECISION_GATE_HOOK_PATH, record.baseSha256)
  );
}

/**
 * Decides which of the project's copies of the plugin's files an update
 * keeps. A copy is removable when the plugin is `confirmed`, the lock
 * records it as `core` (the skill's files as `skill`) and `installed`, its
 * bytes hash to the recorded base, the lock's `skip` does not list it,
 * `.claude/settings.local.json` does not name it, it is a regular file, and
 * (for a hook) `keepHooks` is not true. A guard the project has and that is
 * not removable is kept, with the first reason that applies; one the project
 * lacks is neither kept nor removed, so an update never adds a guard.
 *
 * Only when `confirmed`, the project scripts are scanned once: every
 * `.mjs`/`.js` file anywhere under `.claude/hooks/` and directly under `bin/`
 * and `bin/lib/`, never through a symlink. When the scan cannot check an
 * entry, every present guard and helper stays, a guard with the reason
 * `<path> could not be checked, and may use it` (the first such path,
 * sorted). Otherwise an otherwise removable guard stays, with the reason
 * `<script> uses it`, when a staying script outside a whole-line comment
 * imports it, names it after a `/` or `\` as a whole file name, or holds its
 * bare file name alone in quotes; a kept guard is a staying script, so this
 * repeats until stable. Both reasons come after every other one. A helper is kept when a
 * kept guard imports it (transitively, even when the project lacks it), when
 * it is not removable, or when a staying script names it. The skill is one
 * set: removed only when every payload file the project has is removable. The
 * decision gate stays when an edited baseline copy is present and the ledger
 * has no harness-extras, confirmed or not. Reads the project and the
 * plugin's hooks payload; writes nothing.
 *
 * @throws `Error` when the plugin's own hooks payload cannot be read.
 *
 * @example
 * ```ts
 * import { planPluginCopies } from "./plugin-copies.js";
 *
 * const copies = planPluginCopies({ targetDir: "/work/app", lock, ledger: [], confirmed: true });
 * console.log(copies.removedHooks);
 * ```
 */
export function planPluginCopies(input: PluginCopiesInput): PluginCopies {
  const { targetDir } = input;
  const facts: Facts = {
    input,
    records: new Map(
      (input.lock?.files ?? []).map((file) => [file.path, file]),
    ),
    skip: new Set(input.lock?.skip ?? []),
    localSettings: readLocalSettings(targetDir),
  };

  // Unconfirmed, every copy stays: the scan could not change the outcome.
  const scan = input.confirmed ? scanScripts(targetDir) : NO_SCAN;
  const reasons = new Map<string, string>();
  const pending = new Set<string>();
  for (const name of GUARD_HOOKS) {
    const path = `${HOOKS_DIR}/${name}`;
    if (projectEntry(targetDir, path).kind === "absent") continue;
    const reason =
      keepReason(facts, path, "core", true) ??
      (scan.unchecked === undefined
        ? undefined
        : `${scan.unchecked} could not be checked, and may use it`);
    if (reason === undefined) pending.add(path);
    else reasons.set(path, reason);
  }
  // A guard a staying script uses stays. Removable helpers and the pending
  // guards are not staying scripts; a newly kept guard is, so repeat.
  const removableHelpers = new Set(
    GUARD_HELPERS.map(({ path }) => path).filter(
      (path) => keepReason(facts, path, "core", true) === undefined,
    ),
  );
  const scripts = [...scan.scripts].sort(([a], [b]) => (a < b ? -1 : 1));
  for (let changed = true; changed;) {
    changed = false;
    for (const path of pending) {
      const user = scripts.find(
        ([script, text]) =>
          script !== path &&
          !pending.has(script) &&
          !removableHelpers.has(script) &&
          usesFile(text, basename(path)),
      );
      if (user === undefined) continue;
      pending.delete(path);
      reasons.set(path, `${user[0]} uses it`);
      changed = true;
    }
  }
  const keptHooks = [...reasons]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, reason]) => ({
      path,
      source: guardSource(facts, path),
      reason,
    }));
  const removedGuards = [...pending].sort();

  const helpers = planHelpers(
    facts,
    keptHooks.map(({ path }) => basename(path)),
    removedGuards,
    scan,
  );
  const skill = planSkill(facts);
  return {
    confirmed: input.confirmed,
    keptHooks,
    keptHelpers: helpers.kept,
    removedHooks: [...removedGuards, ...helpers.removed],
    keptSkill: skill.keptSkill,
    removesSkill: skill.removesSkill,
    keepsDecisionGate: keepsDecisionGate(facts),
  };
}
