// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The groundwork plugin's payload as this CLI ships it, read-only. Since
 * 2.0.0 the CLI installs no copy of the `/customize` skill: the groundwork
 * Claude Code plugin ships it. `--update` still reads the skill's payload
 * (to stage it, and to refresh a 1.x project's own copy), and
 * `--add-pack`/`--update` judge a project's existing copy against it.
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAsset } from "./assets.js";
import {
  CLAUDE_DEST_SEGMENTS,
  CUSTOMIZE_SKILL_ENTRY_FILE,
  CUSTOMIZE_SKILL_FILE_NAMES,
  CUSTOMIZE_SKILL_STEP_FILE_NAMES,
} from "./customize-paths.js";

/**
 * The groundwork plugin's payload directory: `packages/plugin` in a source
 * checkout, or `plugin/` beside `dist/` in a published tarball (vendored by
 * `scripts/vendor-assets.mjs`). It holds `skills/customize/`, the skill's
 * `src/` data and `hooks/`.
 *
 * @throws The `Error` `resolveAsset` raises when neither layout has it.
 *
 * @example
 * ```ts
 * import { join } from "node:path";
 * import { pluginDir } from "./plugin.js";
 *
 * const hooksDir = join(pluginDir(), "hooks");
 * ```
 */
export function pluginDir(): string {
  return resolveAsset({ repo: "packages/plugin", local: "plugin" });
}

/** A string-valued errno field (`code`, `syscall`) of a thrown value, if it has one. */
function errnoField(
  error: unknown,
  field: "code" | "syscall",
): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const value: unknown = Reflect.get(error, field);
  return typeof value === "string" ? value : undefined;
}

/** One payload file: its name inside a copy of the skill and its exact bytes. */
interface PayloadFile {
  readonly name: string;
  readonly bytes: Buffer;
}

/**
 * The payload files sourced from the plugin's `skills/customize/` (the
 * entry file and its step files); every other one comes from its `src/`.
 */
const SKILL_DIR_FILE_NAMES: ReadonlySet<string> = new Set<string>([
  CUSTOMIZE_SKILL_ENTRY_FILE,
  ...CUSTOMIZE_SKILL_STEP_FILE_NAMES,
]);

/**
 * The order the payload is read and returned in: every other file, then
 * `SKILL.md` last, so a writer that copies it in this order never leaves a
 * loadable `SKILL.md` beside a missing data or step file.
 */
const PAYLOAD_ORDER: readonly string[] = [
  ...CUSTOMIZE_SKILL_FILE_NAMES.filter(
    (name) => name !== CUSTOMIZE_SKILL_ENTRY_FILE,
  ),
  CUSTOMIZE_SKILL_ENTRY_FILE,
];

/** The prefix of every payload read failure. */
const PAYLOAD_READ_ERROR = "could not read the /customize skill's source";

/** The plugin directory, or a payload read failure naming why it was not found. */
function payloadRoot(sourceDir: string | undefined): string {
  if (sourceDir !== undefined) return sourceDir;
  try {
    return pluginDir();
  } catch (cause) {
    throw new Error(`${PAYLOAD_READ_ERROR}: the plugin payload was not found`, {
      cause,
    });
  }
}

/**
 * Reads every file of the `/customize` skill's payload from the groundwork
 * plugin (`sourceDir`, default {@link pluginDir}), `SKILL.md` last:
 * `SKILL.md` and the step files from `skills/customize/`, the data files from
 * `src/`. Reads only. A missing or unreadable source file is a broken CLI
 * install, not something to degrade past: it throws an `Error` whose message
 * starts "could not read the /customize skill's source", says "is missing"
 * only for `ENOENT`, names the path, and chains the raw read error (its errno
 * intact) as `cause`.
 *
 * @example
 * ```ts
 * import { readCustomizeSkillPayload } from "./plugin.js";
 *
 * for (const file of readCustomizeSkillPayload()) {
 *   console.log(file.name, file.bytes.length);
 * }
 * ```
 */
export function readCustomizeSkillPayload(
  sourceDir?: string,
): readonly { name: string; bytes: Buffer }[] {
  const root = payloadRoot(sourceDir);
  return PAYLOAD_ORDER.map((name) => {
    const from = SKILL_DIR_FILE_NAMES.has(name)
      ? join(root, "skills", "customize", name)
      : join(root, "src", name);
    try {
      return { name, bytes: readFileSync(from) };
    } catch (cause) {
      const code = errnoField(cause, "code");
      const detail =
        code === "ENOENT"
          ? `${from} is missing`
          : `${from}: ${code ?? (cause instanceof Error ? cause.message : String(cause))}`;
      throw new Error(`${PAYLOAD_READ_ERROR}: ${detail}`, { cause });
    }
  });
}

/** Why `<targetDir>/<segments>` cannot hold a copy: its first component that is a symlink or not a directory, if any. */
function firstUnusableComponent(
  targetDir: string,
  segments: readonly string[],
): string | undefined {
  let dir = targetDir;
  for (const segment of segments) {
    dir = join(dir, segment);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat === undefined) {
      return undefined;
    }
    if (stat.isSymbolicLink()) {
      return `${dir} is a symlink`;
    }
    if (!stat.isDirectory()) {
      return `${dir} is not a directory`;
    }
  }
  return undefined;
}

/** The read-failure codes that mean "this entry is not ours to read" -- a permission refusal, not a fault. */
const UNREADABLE_CODES: ReadonlySet<string> = new Set(["EACCES", "EPERM"]);

/** The outcome of comparing one existing regular file against the payload. */
type FileComparison = "match" | "mismatch" | "unreadable";

/**
 * Whether the regular file at `path` holds exactly `bytes`: `"match"`,
 * `"mismatch"`, or `"unreadable"` when the read is refused with `EACCES` or
 * `EPERM`.
 *
 * @throws `Error` ("could not read <path>", raw error as `cause`) on any other
 * read failure (`EIO`, `EMFILE`, an `ENOENT`/`ELOOP` race after `lstat`, or a
 * code-less error): a fault is not evidence about the entry.
 */
function regularFileMatches(path: string, bytes: Buffer): FileComparison {
  let existing: Buffer;
  try {
    existing = readFileSync(path);
  } catch (error) {
    const code = errnoField(error, "code");
    if (code !== undefined && UNREADABLE_CODES.has(code)) {
      return "unreadable";
    }
    throw new Error(`could not read ${path}`, { cause: error });
  }
  return existing.equals(bytes) ? "match" : "mismatch";
}

/** What is at `.claude/skills/customize/`, judged against the payload. */
type ExistingSkill =
  | { readonly kind: "current" }
  | { readonly kind: "partial"; readonly matching: number }
  | { readonly kind: "foreign"; readonly uncomparable: boolean };

/**
 * Classifies the existing `.claude/skills/customize/` by `lstat` (a symlink,
 * FIFO or directory where a payload file is expected is never read):
 * `"current"` when every payload file is a regular file matching the payload
 * byte-for-byte; `"partial"` when no `SKILL.md` exists and every other entry
 * present matches (`matching` counts them); `"foreign"` otherwise, stopping at
 * the first offending entry, `uncomparable` when it is not a regular file or
 * could not be read. A failing `lstat` throws, wrapped with the raw error as
 * `cause`.
 */
function classifyExistingSkill(
  existingDir: string,
  payload: readonly PayloadFile[],
): ExistingSkill {
  let matching = 0;
  let entryLoadable = false;
  for (const { name, bytes } of payload) {
    const installedPath = join(existingDir, name);
    let stat;
    try {
      stat = lstatSync(installedPath, { throwIfNoEntry: false });
    } catch (cause) {
      throw new Error(`could not inspect ${installedPath}`, { cause });
    }
    if (stat === undefined) {
      continue;
    }
    const isFile = stat.isFile();
    const verdict: FileComparison = isFile
      ? regularFileMatches(installedPath, bytes)
      : "mismatch";
    if (verdict === "unreadable") {
      return { kind: "foreign", uncomparable: true };
    }
    if (verdict === "mismatch") {
      return { kind: "foreign", uncomparable: !isFile };
    }
    matching++;
    entryLoadable ||= name === CUSTOMIZE_SKILL_ENTRY_FILE;
  }
  if (matching === payload.length) {
    return { kind: "current" };
  }
  if (entryLoadable) {
    return { kind: "foreign", uncomparable: false };
  }
  return { kind: "partial", matching };
}

/** Errno codes that mean a project entry itself cannot be inspected by this process. */
const UNINSPECTABLE_ENTRY_CODES: ReadonlySet<string> = new Set([
  "EACCES",
  "EPERM",
  "ELOOP",
  "ENOTDIR",
  "ENAMETOOLONG",
]);

/**
 * True when `error`, or the raw error a wrapper carries as `cause`, has one
 * of {@link UNINSPECTABLE_ENTRY_CODES}.
 */
function isUninspectableEntryError(error: unknown): boolean {
  let current: unknown = error;
  // Bounded: the wrappers above wrap at most once over the raw fs error.
  for (let depth = 0; depth < 3 && current !== undefined; depth++) {
    const code = errnoField(current, "code");
    if (code !== undefined) {
      return UNINSPECTABLE_ENTRY_CODES.has(code);
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/**
 * A read-only verdict on the project's own `.claude/skills/customize/` (a
 * copy a 1.x release installed) against this CLI's `/customize` payload:
 * `"current"` when every payload file there is a regular file byte-identical
 * to the payload; `"absent"` when there is no payload file there at all (no
 * `.claude`, no `skills/customize/`, or an empty one); `"stale"` when there
 * are regular files that differ, or only some of the payload; `"unusable"`
 * when `.claude`, `.claude/skills` or `.claude/skills/customize` is a symlink
 * or not a directory, a payload name holds a symlink, directory or other
 * non-regular entry, or an entry cannot be inspected or read because of the
 * project entry itself (`EACCES`, `EPERM`, `ELOOP`, `ENOTDIR`,
 * `ENAMETOOLONG`). Decided by `lstat`, never following a symlink; it never
 * writes, removes or repairs anything.
 *
 * @throws The "could not read the /customize skill's source" `Error` (raw
 * error as `cause`) when this CLI's own payload cannot be located or read --
 * a broken install, never a fact about the project. Any other failure while
 * inspecting the project's copy (a machine fault such as `EIO`/`EMFILE`, or
 * a bug) is rethrown as a "could not inspect the /customize skill copy at
 * <path>" `Error` with the original as `cause`.
 *
 * @example
 * ```ts
 * import { inspectCustomizeSkill } from "./plugin.js";
 * if (inspectCustomizeSkill("/work/app") !== "current") console.log("update the copy first");
 * ```
 */
export function inspectCustomizeSkill(
  targetDir: string,
): "current" | "absent" | "stale" | "unusable" {
  // Outside the try: a failure to read this CLI's own payload is a broken
  // install and must throw, never become a verdict about the project.
  const payload = readCustomizeSkillPayload();
  const existingDir = join(targetDir, ...CLAUDE_DEST_SEGMENTS);
  let existing: ExistingSkill;
  try {
    if (firstUnusableComponent(targetDir, CLAUDE_DEST_SEGMENTS) !== undefined) {
      return "unusable";
    }
    existing = classifyExistingSkill(existingDir, payload);
  } catch (error) {
    // A project entry this process cannot inspect (permissions, a symlink
    // loop, a component that is not a directory, an over-long name) cannot
    // be confirmed current, so "unusable" is the truthful answer. Anything
    // else (a machine fault or a bug) is not a fact about the project and is
    // rethrown, worded for this read-only path.
    if (isUninspectableEntryError(error)) {
      return "unusable";
    }
    throw new Error(
      `could not inspect the /customize skill copy at ${existingDir}`,
      { cause: error },
    );
  }
  switch (existing.kind) {
    case "current":
      return "current";
    case "partial":
      return existing.matching === 0 ? "absent" : "stale";
    case "foreign":
      return existing.uncomparable ? "unusable" : "stale";
    default: {
      const exhaustive: never = existing;
      throw new Error(`unhandled skill state: ${JSON.stringify(exhaustive)}`);
    }
  }
}
