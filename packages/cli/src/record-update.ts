// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--record-update`: the Record step of `/customize update`. After the skill
 * applied the staging `--update` wrote under `.groundwork/update/`, this
 * reads that staging, the previous lock, the pack ledger and the project's
 * files, works out from the disk what happened to each plan entry, and
 * records it: the base snapshot, the ledger, the lock; then removes the
 * staging. Every refusal is a `CliUsageError` raised before the first write,
 * and nothing outside `.groundwork/` is ever written.
 */
import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isLexicallyContained, isPathContained } from "./emit.js";
import {
  assertDirectoryComponent,
  assertFileDestination,
  FsGuardRefusal,
} from "./fs-guard.js";
import { resolveCliVersion } from "./inventory.js";
import {
  BASE_DIR,
  BASE_SUFFIX,
  buildLock,
  LOCK_FILE,
  parseLock,
  serializeLock,
} from "./lock.js";
import type { Lock, LockFile } from "./lock.js";
import { hasWellFormedHookArgs, isRecord } from "./merge-json.js";
import { LEDGER_PATH, sha256Hex } from "./pack-installation.js";
import { observeAppliedWiring } from "./pack-wiring-diff.js";
import type { PackManifest } from "./packs.js";
import { describeEntry, projectEntry } from "./project-entry.js";
import { InvalidLedgerError, readMergeableLedger } from "./record-bootstrap.js";
import { errnoCode } from "./survey/internal/read-guard.js";
import { stagedNameFor } from "./staging.js";
import { assertUpdateTarget, messageOf } from "./update-common.js";
import { CliUsageError } from "./usage.js";

/**
 * What {@link runRecordUpdate} records: the project, and the paths the owner
 * kept (`--kept`) or skipped (`--skipped`) while applying the update.
 *
 * @example
 * ```ts
 * const options: RecordUpdateOptions = { targetDir: "/work/app", kept: ["eslint.config.js"] };
 * ```
 */
export interface RecordUpdateOptions {
  readonly targetDir: string;
  readonly kept?: readonly string[];
  readonly skipped?: readonly string[];
}

/**
 * Overridable collaborators of {@link runRecordUpdate}: the running CLI's
 * version (default `resolveCliVersion()`) and the clock (default `new Date()`).
 *
 * @example
 * ```ts
 * const deps: RecordUpdateDeps = { runningVersion: "1.9.0", now: () => new Date(0) };
 * ```
 */
export interface RecordUpdateDeps {
  readonly runningVersion?: string;
  readonly now?: () => Date;
}

const UPDATE_DIR = ".groundwork/update";
const PLAN_FILE = `${UPDATE_DIR}/plan.json`;
const LOCK_NEXT = "lock-next.json";
const PLAN_KIND = "m3l-groundwork/update-plan";
const TEMP_SUFFIX = ".record-update.tmp";
const ADVICE = "remove or rename it, then re-run with --record-update";
const RERUN_UPDATE =
  "run --update again, apply it with /groundwork:customize update, then --record-update";
const RERUN_RECORD = "re-run --record-update";
/** Actions lock-next.json assumes applied when their default is `apply`. */
const ASSUMED_APPLIED: ReadonlySet<string> = new Set([
  "take",
  "add",
  "merge",
  "delete",
  "rename",
]);
const OUTCOMES = ["applied", "resolved", "kept", "skipped", "deleted"] as const;
type Outcome = (typeof OUTCOMES)[number];
/** Bytes searched for a NUL to tell a binary file from a text one. */
const BINARY_PROBE = 8000;

/** One plan entry, as validated from `plan.json`. */
interface PlanEntry {
  readonly path: string;
  readonly source: string;
  readonly action: string;
  readonly default: string;
  readonly oursSha256: string | null;
  readonly theirsSha256: string | null;
  readonly renamedTo: string | undefined;
  readonly stagedTheirs: string | undefined;
  /** `staged.merged`: the staged clean-merge result of a `merge` entry. */
  readonly stagedMerged: string | undefined;
}

/** The parts of `plan.json` this command reads. */
interface Plan {
  readonly cliVersion: string;
  readonly targetDir: string;
  readonly baseVersion: string;
  readonly lockSha256: string | null;
  readonly entries: readonly PlanEntry[];
  readonly packs: readonly {
    readonly name: string;
    readonly outdated: boolean;
  }[];
  /** `plan.staged.files`: staged name (relative to the staging) to sha256. */
  readonly staged: ReadonlyMap<string, string>;
}

/** A plan entry with what happened to it; `outcome` is undefined for `current`. */
interface Judged {
  readonly entry: PlanEntry;
  readonly outcome: Outcome | undefined;
  /** `renamedTo` for a rename, else `path`. */
  readonly target: string;
}

function usage(message: string): CliUsageError {
  return new CliUsageError(message);
}

/** Native-separator absolute path of a `/`-separated project-relative one. */
function inTarget(targetDir: string, rel: string): string {
  return join(targetDir, ...rel.split("/"));
}

function isSafeRelative(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

function malformed(what: string): CliUsageError {
  return usage(`${PLAN_FILE} is malformed (${what}) -- ${RERUN_UPDATE}`);
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value: unknown = Object.hasOwn(record, key) ? record[key] : undefined;
  if (typeof value !== "string") throw malformed(`${key} is not a string`);
  return value;
}

function hashField(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value: unknown = Object.hasOwn(record, key) ? record[key] : undefined;
  if (value === null || typeof value === "string") return value;
  throw malformed(`${key} is neither a string nor null`);
}

function pathField(record: Record<string, unknown>, key: string): string {
  const value = stringField(record, key);
  if (!isSafeRelative(value)) {
    throw malformed(`${key} ${JSON.stringify(value)} is not a relative path`);
  }
  return value;
}

function arrayField(
  record: Record<string, unknown>,
  key: string,
): readonly unknown[] {
  const value: unknown = Object.hasOwn(record, key) ? record[key] : undefined;
  if (!Array.isArray(value)) throw malformed(`${key} is not an array`);
  return value as readonly unknown[];
}

function recordField(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value: unknown = Object.hasOwn(record, key) ? record[key] : undefined;
  if (!isRecord(value)) throw malformed(`${key} is not an object`);
  return value;
}

function parseEntry(raw: unknown): PlanEntry {
  if (!isRecord(raw)) throw malformed("a files entry is not an object");
  const staged = recordField(raw, "staged");
  const renamed: unknown = Object.hasOwn(raw, "renamedTo")
    ? raw["renamedTo"]
    : undefined;
  const theirs: unknown = Object.hasOwn(staged, "theirs")
    ? staged["theirs"]
    : undefined;
  const merged: unknown = Object.hasOwn(staged, "merged")
    ? staged["merged"]
    : undefined;
  return {
    path: pathField(raw, "path"),
    source: stringField(raw, "source"),
    action: stringField(raw, "action"),
    default: stringField(raw, "default"),
    oursSha256: hashField(raw, "oursSha256"),
    theirsSha256: hashField(raw, "theirsSha256"),
    renamedTo: renamed === undefined ? undefined : pathField(raw, "renamedTo"),
    stagedTheirs:
      theirs === undefined ? undefined : pathField(staged, "theirs"),
    stagedMerged:
      merged === undefined ? undefined : pathField(staged, "merged"),
  };
}

function parsePlan(text: string): Plan {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The SyntaxError is deliberately not chained: its message can quote
    // the file's content.
    throw usage(`${PLAN_FILE} is not valid JSON -- ${RERUN_UPDATE}`);
  }
  if (
    !isRecord(value) ||
    !Object.hasOwn(value, "kind") ||
    value["kind"] !== PLAN_KIND ||
    !Object.hasOwn(value, "schemaVersion") ||
    value["schemaVersion"] !== 1
  ) {
    throw usage(
      `${PLAN_FILE} is not a schema-1 ${PLAN_KIND} -- ${RERUN_UPDATE}`,
    );
  }
  const base = recordField(value, "base");
  const staged = new Map<string, string>();
  for (const raw of arrayField(recordField(value, "staged"), "files")) {
    if (!isRecord(raw)) throw malformed("a staged file is not an object");
    staged.set(pathField(raw, "staged"), stringField(raw, "sha256"));
  }
  const packs = arrayField(value, "packs").map((raw) => {
    if (!isRecord(raw)) throw malformed("a packs entry is not an object");
    const outdated: unknown = Object.hasOwn(raw, "outdated")
      ? raw["outdated"]
      : undefined;
    return { name: stringField(raw, "name"), outdated: outdated === true };
  });
  const version: unknown = Object.hasOwn(base, "version")
    ? base["version"]
    : undefined;
  return {
    cliVersion: stringField(value, "cliVersion"),
    targetDir: stringField(value, "targetDir"),
    baseVersion: typeof version === "string" ? version : "unknown",
    lockSha256: hashField(base, "lockSha256"),
    entries: arrayField(value, "files").map(parseEntry),
    packs,
    staged,
  };
}

/** Runs an fs-guard check, turning its refusal into a usage error. */
function guarded(check: () => void): void {
  try {
    check();
  } catch (error) {
    if (error instanceof FsGuardRefusal) {
      throw new CliUsageError(error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * The project's plain file at `rel`, `undefined` when absent. Another kind
 * of entry (a symlink, a directory) is a usage refusal; an I/O failure
 * inspecting or reading it is a plain `Error` (exit 1), the read's failure
 * chained as `cause`.
 */
function readProjectBytes(targetDir: string, rel: string): Buffer | undefined {
  const entry = projectEntry(targetDir, rel);
  if (entry.kind === "absent") return undefined;
  if (entry.kind === "unreadable") {
    throw new Error(
      `${describeEntry(rel, entry)} -- fix the cause, then ${RERUN_RECORD}`,
    );
  }
  if (entry.kind !== "file") {
    throw usage(
      `${describeEntry(rel, entry)} -- --record-update reads only plain files`,
    );
  }
  try {
    return readFileSync(inTarget(targetDir, rel));
  } catch (cause) {
    throw new Error(
      `${rel} could not be read (${messageOf(cause)}) -- fix the cause, then ${RERUN_RECORD}`,
      { cause },
    );
  }
}

/**
 * Refuses, as a usage error naming the path, a symlink or non-directory
 * component under `.groundwork/base/` on the way to the base copy `rel`, or
 * a symlink or directory at `rel` itself: a write would follow the link or
 * fail midway.
 */
function assertBaseDestination(targetDir: string, rel: string): void {
  const parts = rel.split("/");
  const baseDepth = BASE_DIR.split("/").length;
  for (let depth = baseDepth + 1; depth < parts.length; depth++) {
    const dir = inTarget(targetDir, parts.slice(0, depth).join("/"));
    guarded(() => {
      assertDirectoryComponent(dir, ADVICE);
    });
  }
  guarded(() => {
    assertFileDestination(inTarget(targetDir, rel), ADVICE);
  });
}

/**
 * The sha256 `plan.staged.files` lists for the staged file `staged`; an
 * unlisted file is refused as a usage error. The one owner of that refusal.
 */
function listedHash(plan: Plan, staged: string): string {
  const hash = plan.staged.get(staged);
  if (hash === undefined) {
    throw usage(
      `${UPDATE_DIR}/${staged} is not listed in ${PLAN_FILE}'s staged files -- ${RERUN_UPDATE}`,
    );
  }
  return hash;
}

/** Reads one staged file, verified against `plan.staged.files`. */
function readStaged(targetDir: string, plan: Plan, staged: string): Buffer {
  const expected = listedHash(plan, staged);
  const bytes = readProjectBytes(targetDir, `${UPDATE_DIR}/${staged}`);
  if (bytes === undefined) {
    throw usage(`${UPDATE_DIR}/${staged} is missing -- ${RERUN_UPDATE}`);
  }
  if (sha256Hex(bytes) !== expected) {
    throw usage(
      `${UPDATE_DIR}/${staged} changed since --update staged it -- ${RERUN_UPDATE}`,
    );
  }
  return bytes;
}

function parseLockOrRefuse(text: string, what: string): Lock {
  try {
    return parseLock(text);
  } catch (cause) {
    throw new CliUsageError(`${what} is not a valid lock -- ${RERUN_UPDATE}`, {
      cause,
    });
  }
}

/** True when a text file holds a merge-conflict marker line. */
function hasConflictMarkers(bytes: Buffer): boolean {
  if (bytes.subarray(0, BINARY_PROBE).includes(0)) return false;
  const lines = bytes.toString("utf8").split(/\r?\n/);
  const diff3 = lines.some((line) => line.startsWith("|||||||"));
  return lines.some(
    (line) =>
      line.startsWith("<<<<<<< ") ||
      line.startsWith(">>>>>>> ") ||
      (diff3 && line === "======="),
  );
}

/** Refuses `--kept`/`--skipped` paths that are not actionable plan entries, or given to both. */
function assertFlagPaths(
  plan: Plan,
  kept: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
): void {
  const actionable = new Set(
    plan.entries.filter((e) => e.action !== "current").map((e) => e.path),
  );
  for (const [flag, paths] of [
    ["--kept", kept],
    ["--skipped", skipped],
  ] as const) {
    for (const path of paths) {
      if (!actionable.has(path)) {
        throw usage(
          `${flag} ${path}: not a file the staged update changes -- name a path from ${PLAN_FILE} whose action is not current`,
        );
      }
    }
  }
  for (const path of kept) {
    if (skipped.has(path)) {
      throw usage(`${path} was given to both --kept and --skipped`);
    }
  }
}

/**
 * The sha256 `plan.staged.files` lists for a `merge` entry's staged clean
 * merge, `undefined` for any other entry. A named but unlisted merge is
 * refused as {@link readStaged} refuses any unlisted staged file (both go
 * through {@link listedHash}). The lookup runs before any `--skipped` or
 * `--kept` flag for the entry is considered, so a malformed plan is refused
 * regardless of the flags given.
 */
function mergedHashOf(plan: Plan, entry: PlanEntry): string | undefined {
  if (entry.action !== "merge" || entry.stagedMerged === undefined) {
    return undefined;
  }
  return listedHash(plan, entry.stagedMerged);
}

/**
 * Works out one entry's outcome from the disk, refusing flags and renames
 * the disk contradicts. An explicit `--skipped`/`--kept` wins; otherwise a
 * file holding theirs is `applied`, one holding the staged clean merge
 * (`mergedSha256`) is `resolved` -- even when that merge equals the
 * project's own copy, so the lock's base moves forward and the next
 * `--update` does not plan the same merge again -- and one still holding
 * ours is `skipped` (`kept` for a rename). Any other content is `resolved`,
 * except for a `keep` or `skip` entry, which is `skipped`: the update offered
 * it nothing to resolve. A `review` or `conflict` file edited for another
 * reason also reads as `resolved`, since the disk cannot tell the two apart,
 * which is why the owner passes `--skipped` for it.
 */
function judge(
  entry: PlanEntry,
  mergedSha256: string | undefined,
  disk: (path: string) => string | null,
  kept: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
): Judged {
  const target = entry.renamedTo ?? entry.path;
  if (entry.action === "current") {
    return { entry, outcome: undefined, target: entry.path };
  }
  const renamed = entry.renamedTo !== undefined;
  const old = disk(entry.path);
  const now = disk(target);
  const theirsGone = entry.action === "delete" || entry.theirsSha256 === null;
  const done = (outcome: Outcome): Judged => ({ entry, outcome, target });

  if (skipped.has(entry.path)) {
    const consistent = renamed
      ? old !== null && now === null
      : old !== entry.theirsSha256;
    if (!consistent) {
      throw usage(
        theirsGone && !renamed && old === null
          ? `${entry.path} was deleted, so it was not skipped -- drop --skipped ${entry.path}`
          : `--skipped ${entry.path}: the project holds groundwork's version of it -- it was applied, not skipped; drop the flag`,
      );
    }
    return done("skipped");
  }
  if (kept.has(entry.path)) {
    const consistent = renamed
      ? old === null && now === entry.oursSha256
      : old === entry.oursSha256;
    if (!consistent) {
      throw usage(
        `--kept ${entry.path}: the project's file is not the copy it had before the update -- drop the flag, or restore the file`,
      );
    }
    return done(theirsGone ? "skipped" : "kept");
  }
  if (theirsGone) return done(old === null ? "deleted" : "skipped");
  if (renamed) {
    if ((old === null) === (now === null)) {
      throw usage(
        `${entry.path} -> ${target}: the rename is ambiguous (${old === null ? "neither path exists" : "both paths exist"}) -- finish it, or pass --kept or --skipped ${entry.path}`,
      );
    }
    if (old !== null) return done("skipped");
  }
  if (now === entry.theirsSha256) return done("applied");
  if (now !== null && now === mergedSha256) return done("resolved");
  if (now === entry.oursSha256) return done(renamed ? "kept" : "skipped");
  // An absent file holds no content to record as resolved.
  if (now === null) return done("skipped");
  // The update offered nothing here, so an edit since the staging is the
  // owner's own, not a resolution (M3L-350).
  if (entry.action === "keep" || entry.action === "skip") {
    return done("skipped");
  }
  return done("resolved");
}

/** The lock to write: lock-next.json with each entry's outcome applied. */
function nextLock(
  next: Lock,
  previous: Lock | undefined,
  judged: readonly Judged[],
  updatedAt: string,
): Lock {
  const files = new Map(next.files.map((file) => [file.path, file]));
  const prior = new Map(
    (previous?.files ?? []).map((file) => [file.path, file]),
  );
  for (const { entry, outcome, target } of judged) {
    if (outcome === undefined) continue;
    switch (outcome) {
      case "applied":
      case "resolved":
      case "kept": {
        const theirs = entry.theirsSha256;
        if (theirs === null) break;
        const source =
          files.get(target)?.source ??
          files.get(entry.path)?.source ??
          entry.source;
        if (entry.renamedTo !== undefined) files.delete(entry.path);
        const record: LockFile = {
          path: target,
          source,
          baseSha256: theirs,
          status: outcome === "kept" ? "kept" : "installed",
        };
        files.set(target, record);
        break;
      }
      case "deleted":
        files.delete(entry.path);
        break;
      case "skipped": {
        if (entry.default !== "apply" || !ASSUMED_APPLIED.has(entry.action)) {
          break;
        }
        const before = prior.get(entry.path);
        if (before === undefined) files.delete(entry.path);
        else files.set(entry.path, before);
        if (entry.renamedTo !== undefined) files.delete(entry.renamedTo);
        break;
      }
      default: {
        const exhaustive: never = outcome;
        throw new Error(`unhandled outcome ${String(exhaustive)}`);
      }
    }
  }
  return buildLock({
    baseVersion: next.baseVersion,
    origin: next.origin,
    tokens: next.tokens,
    via: next.via,
    updatedAt,
    skip: next.skip,
    files: [...files.values()],
  });
}

function basePathOf(path: string): string {
  return stagedNameFor(`${BASE_DIR}/${path}`, BASE_SUFFIX);
}

function packOf(source: string): string | undefined {
  return source.startsWith("pack:") ? source.slice("pack:".length) : undefined;
}

function isWritten(outcome: Outcome | undefined): boolean {
  return outcome === "applied" || outcome === "resolved";
}

/** A light shape check of a staged manifest's `wiring`, enough for {@link observeAppliedWiring}. */
function parseManifest(bytes: Buffer, name: string): PackManifest {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    // Not chained: the SyntaxError can quote the content.
    throw usage(`the staged manifest of pack ${name} is not valid JSON`);
  }
  if (!isRecord(value) || !isWellFormedWiring(own(value, "wiring"))) {
    throw usage(
      `the staged manifest of pack ${name} has a malformed wiring -- ${RERUN_UPDATE}`,
    );
  }
  return value as unknown as PackManifest;
}

/** `record[key]` when it is an own property, else `undefined`. */
function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function isRecordArray(
  value: unknown,
  each: (item: Record<string, unknown>) => boolean,
): boolean {
  return (
    Array.isArray(value) &&
    (value as unknown[]).every((item) => isRecord(item) && each(item))
  );
}

/**
 * The whole wiring shape {@link observeAppliedWiring} walks: `settings` a
 * record of arrays of entries, each with a `hooks` array of hooks with a
 * string `command` (and, when present, an `args` array of strings); `settingsTopLevel` absent or a record; `packageScripts`
 * a record of strings; `verifySteps` an array of steps with a string `id`.
 */
function isWellFormedWiring(wiring: unknown): boolean {
  if (!isRecord(wiring)) return false;
  const settings = own(wiring, "settings");
  const topLevel = own(wiring, "settingsTopLevel");
  const scripts = own(wiring, "packageScripts");
  return (
    isRecord(settings) &&
    Object.keys(settings).every((event) =>
      isRecordArray(own(settings, event), (entry) =>
        isRecordArray(
          own(entry, "hooks"),
          (hook) =>
            typeof own(hook, "command") === "string" &&
            hasWellFormedHookArgs(hook),
        ),
      ),
    ) &&
    (topLevel === undefined || isRecord(topLevel)) &&
    isRecord(scripts) &&
    Object.keys(scripts).every(
      (key) => typeof own(scripts, key) === "string",
    ) &&
    isRecordArray(
      own(wiring, "verifySteps"),
      (step) => typeof own(step, "id") === "string",
    )
  );
}

interface FileRecord {
  readonly path: string;
  readonly sha256: string | null;
}

function pathOfRecord(value: unknown): string | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, "path")) return undefined;
  const path: unknown = value["path"];
  return typeof path === "string" ? path : undefined;
}

/** What one ledger entry needs to be re-recorded. */
interface PackContext {
  readonly judged: readonly Judged[];
  readonly disk: (path: string) => string | null;
  readonly targetDir: string;
  readonly cliVersion: string;
  readonly installedAt: string;
}

/**
 * The `files` of an outdated pack's entry, rebuilt from the disk. A skipped
 * path in `dropped` is left out: the file there is the project's own.
 */
function outdatedFiles(
  name: string,
  dropped: ReadonlySet<string | undefined>,
  ctx: PackContext,
): FileRecord[] {
  const files: FileRecord[] = [];
  for (const { entry, outcome, target } of ctx.judged) {
    if (packOf(entry.source) !== name || outcome === "deleted") continue;
    if (outcome === "skipped" && dropped.has(entry.path)) continue;
    const path = outcome === "skipped" ? entry.path : target;
    const hash = ctx.disk(path);
    if (hash === null) continue;
    files.push({
      path,
      sha256: isWritten(outcome) || hash === entry.theirsSha256 ? hash : null,
    });
  }
  return files;
}

function touchedFiles(
  name: string,
  current: readonly unknown[],
  ctx: PackContext,
): unknown[] {
  const files = [...current];
  const drop = (path: string): void => {
    for (let i = files.length - 1; i >= 0; i--) {
      if (pathOfRecord(files[i]) === path) files.splice(i, 1);
    }
  };
  for (const { entry, outcome, target } of ctx.judged) {
    if (packOf(entry.source) !== name) continue;
    if (outcome === "deleted") {
      drop(entry.path);
      continue;
    }
    if (!isWritten(outcome)) continue;
    if (entry.renamedTo !== undefined) drop(entry.path);
    const record = { path: target, sha256: ctx.disk(target) };
    const at = files.findIndex((file) => pathOfRecord(file) === target);
    if (at === -1) files.push(record);
    else files[at] = { ...(files[at] as Record<string, unknown>), ...record };
  }
  return files;
}

function rerecord(
  entry: Record<string, unknown>,
  outdated: boolean,
  manifest:
    { readonly bytes: Buffer; readonly manifest: PackManifest } | undefined,
  ctx: PackContext,
): Record<string, unknown> {
  const name = String(entry["name"]);
  const current: unknown = Object.hasOwn(entry, "files")
    ? entry["files"]
    : undefined;
  const dropped: unknown = Object.hasOwn(entry, "dropped")
    ? entry["dropped"]
    : undefined;
  const droppedPaths = new Set(
    Array.isArray(dropped) ? (dropped as unknown[]).map(pathOfRecord) : [],
  );
  const files: unknown[] = outdated
    ? outdatedFiles(name, droppedPaths, ctx)
    : touchedFiles(
        name,
        Array.isArray(current) ? (current as unknown[]) : [],
        ctx,
      );
  const inFiles = new Set(files.map(pathOfRecord));
  const wiring: unknown =
    outdated && manifest !== undefined
      ? observeAppliedWiring(ctx.targetDir, manifest.manifest)
      : entry["wiring"];
  return {
    ...entry,
    installedAt: ctx.installedAt,
    via: "update",
    cliVersion: ctx.cliVersion,
    manifestSha256:
      manifest === undefined
        ? entry["manifestSha256"]
        : sha256Hex(manifest.bytes),
    files,
    wiring,
    dropped: Array.isArray(dropped)
      ? (dropped as unknown[]).filter(
          (item) => !inFiles.has(pathOfRecord(item)),
        )
      : dropped,
  };
}

/** Writes `data` to `rel` through a temporary sibling and a rename. */
function writeAtomically(targetDir: string, rel: string, data: string): void {
  const temp = inTarget(targetDir, `${rel}${TEMP_SUFFIX}`);
  mkdirSync(dirname(temp), { recursive: true });
  try {
    writeFileSync(temp, data);
    renameSync(temp, inTarget(targetDir, rel));
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best effort: the write/rename failure above is the error to report.
    }
    throw error;
  }
}

/** `--record-update`'s write scope: inside `.groundwork/`, never inside its staging. */
function assertRecordWriteScope(
  targetDir: string,
  paths: readonly string[],
): void {
  const root = resolve(targetDir, ".groundwork");
  const staging = resolve(targetDir, UPDATE_DIR);
  for (const path of paths) {
    const resolved = resolve(targetDir, path);
    assert.ok(
      isPathContained(resolved, root) &&
        !isLexicallyContained(resolved, staging),
      `record-update wrote outside its scope: ${resolved}`,
    );
  }
}

function summaryLine(plan: Plan, judged: readonly Judged[]): string {
  const counts = OUTCOMES.map((outcome) => {
    const n = judged.filter((j) => j.outcome === outcome).length;
    return n === 0 ? undefined : `${String(n)} ${outcome}`;
  }).filter((part) => part !== undefined);
  return `recorded update ${plan.baseVersion} -> ${plan.cliVersion}: ${
    counts.length === 0 ? "nothing to record" : counts.join(", ")
  }`;
}

/**
 * Records an update `/customize update` applied: reads the staging
 * `--update` wrote (`.groundwork/update/`), the lock it was staged against,
 * the pack ledger and the project's files after the apply, works out each
 * plan entry's outcome from the disk (`applied`, `resolved`, `kept`,
 * `skipped` or `deleted`; `options.kept`/`options.skipped` name what the
 * owner kept or skipped), and writes the base snapshot under
 * `.groundwork/base/`, the ledger (only when a pack it lists was updated),
 * then the lock (through a temporary file and a rename), and last removes
 * `.groundwork/update/`. Prints one summary line, plus the re-recorded packs
 * when there are any. Returns 0.
 *
 * Every refusal is a `CliUsageError` raised before the first write: a
 * missing target, a symlinked or non-directory `.groundwork`,
 * `.groundwork/update` or `.groundwork/base`, a symlinked or directory lock
 * or ledger path, no staging or a malformed plan, a plan from another CLI
 * version or for another directory, a lock that changed since the staging
 * (which also refuses recording the same staging twice), a staged file that
 * is missing, altered or unlisted, an invalid ledger, a `--kept`/`--skipped`
 * path the plan does not change or the disk contradicts, an ambiguous
 * rename, or a recorded file still holding conflict markers.
 *
 * A symlink or non-directory component under `.groundwork/base/` on a path
 * the command would write or remove is refused the same way, naming it.
 *
 * @throws `CliUsageError` for a refusal about the project's content; a plain
 *   `Error` (exit 1) for an I/O failure inspecting or reading a project or
 *   staging file before the first write, with the failure as `cause` where
 *   there is one; a plain `Error` with the I/O failure as `cause` when a
 *   write fails -- before the lock is replaced, saying the lock and staging
 *   are unchanged and to re-run `--record-update`; after it, saying the
 *   update is recorded and to remove `.groundwork/update/` by hand;
 *   `AssertionError` for a scope violation (a bug).
 *
 * @example
 * ```ts
 * import { runRecordUpdate } from "./record-update.js";
 *
 * runRecordUpdate({ targetDir: "/work/app", kept: ["eslint.config.js"] });
 * ```
 */
export function runRecordUpdate(
  options: RecordUpdateOptions,
  deps: RecordUpdateDeps = {},
): number {
  const { targetDir } = options;
  assertUpdateTarget(
    targetDir,
    "--record-update",
    "a project whose staged update /groundwork:customize update applied",
  );
  for (const dir of [".groundwork", UPDATE_DIR, BASE_DIR]) {
    guarded(() => {
      assertDirectoryComponent(inTarget(targetDir, dir), ADVICE);
    });
  }
  for (const file of [LOCK_FILE, LEDGER_PATH]) {
    for (const rel of [file, `${file}${TEMP_SUFFIX}`]) {
      guarded(() => {
        assertFileDestination(inTarget(targetDir, rel), ADVICE);
      });
    }
  }

  const planBytes = readProjectBytes(targetDir, PLAN_FILE);
  if (planBytes === undefined) {
    throw usage(
      `${targetDir} has no staged update (${PLAN_FILE} is missing) -- run --update first, apply it with /groundwork:customize update, then --record-update`,
    );
  }
  const plan = parsePlan(planBytes.toString("utf8"));
  const runningVersion = deps.runningVersion ?? resolveCliVersion();
  if (plan.cliVersion !== runningVersion) {
    throw usage(
      `the staged update was made by CLI ${plan.cliVersion}, but this is ${runningVersion} -- record it with the same release: npx @monte3l/groundwork@${plan.cliVersion} . --record-update`,
    );
  }
  let samePlace = false;
  let unresolved = "";
  try {
    samePlace = realpathSync(plan.targetDir) === realpathSync(targetDir);
  } catch (error) {
    // An unresolvable plan directory is simply not this project.
    unresolved = ` (${plan.targetDir} could not be resolved: ${errnoCode(error) ?? "unknown error"})`;
  }
  if (!samePlace) {
    throw usage(
      `the staged update was made for ${plan.targetDir}, not ${targetDir}${unresolved} -- ${RERUN_UPDATE}`,
    );
  }
  const lockBytes = readProjectBytes(targetDir, LOCK_FILE);
  const lockSha = lockBytes === undefined ? null : sha256Hex(lockBytes);
  if (lockSha !== plan.lockSha256) {
    throw usage(
      `${LOCK_FILE} changed since --update staged this update (or the update was already recorded) -- ${RERUN_UPDATE}`,
    );
  }
  const next = parseLockOrRefuse(
    readStaged(targetDir, plan, LOCK_NEXT).toString("utf8"),
    `${UPDATE_DIR}/${LOCK_NEXT}`,
  );
  const previous =
    lockBytes === undefined
      ? undefined
      : parseLockOrRefuse(lockBytes.toString("utf8"), LOCK_FILE);
  let ledger: Record<string, unknown> | undefined;
  try {
    ledger = readMergeableLedger(targetDir, "--record-update");
  } catch (cause) {
    // Only the ledger's content is a usage refusal; an I/O failure reading
    // it stays what it is.
    if (cause instanceof InvalidLedgerError) {
      throw new CliUsageError(cause.message, { cause });
    }
    throw cause;
  }

  const kept = new Set(options.kept ?? []);
  const skipped = new Set(options.skipped ?? []);
  assertFlagPaths(plan, kept, skipped);
  const hashes = new Map<string, string | null>();
  const disk = (path: string): string | null => {
    const known = hashes.get(path);
    if (known !== undefined) return known;
    const bytes = readProjectBytes(targetDir, path);
    const hash = bytes === undefined ? null : sha256Hex(bytes);
    hashes.set(path, hash);
    return hash;
  };
  const judged = plan.entries.map((entry) =>
    judge(entry, mergedHashOf(plan, entry), disk, kept, skipped),
  );
  for (const { outcome, target } of judged) {
    if (!isWritten(outcome)) continue;
    const bytes = readProjectBytes(targetDir, target);
    if (bytes !== undefined && hasConflictMarkers(bytes)) {
      throw usage(
        `${target} still holds conflict markers -- resolve them, then re-run with --record-update`,
      );
    }
  }

  // The base snapshot.
  const baseWrites = new Map<string, Buffer>();
  const baseRemovals: string[] = [];
  for (const { entry, outcome, target } of judged) {
    if (outcome === undefined) {
      const bytes = readProjectBytes(targetDir, entry.path);
      if (bytes !== undefined) baseWrites.set(basePathOf(entry.path), bytes);
      continue;
    }
    if (outcome === "deleted") baseRemovals.push(basePathOf(entry.path));
    if (entry.renamedTo !== undefined && outcome !== "skipped") {
      baseRemovals.push(basePathOf(entry.path));
    }
    if (
      entry.stagedTheirs !== undefined &&
      (isWritten(outcome) || outcome === "kept")
    ) {
      baseWrites.set(
        basePathOf(target),
        readStaged(targetDir, plan, entry.stagedTheirs),
      );
    }
  }

  // The ledger.
  const listed: readonly unknown[] = Array.isArray(ledger?.["packs"])
    ? (ledger["packs"] as unknown[])
    : [];
  const nameOf = (value: unknown): string | undefined => {
    if (!isRecord(value) || !Object.hasOwn(value, "name")) return undefined;
    const name: unknown = value["name"];
    return typeof name === "string" ? name : undefined;
  };
  const listedNames = new Set(listed.map(nameOf));
  const outdated = new Set(
    plan.packs.filter((pack) => pack.outdated).map((pack) => pack.name),
  );
  const touched = judged
    .filter(({ outcome }) => isWritten(outcome) || outcome === "deleted")
    .map(({ entry }) => packOf(entry.source));
  const updated = [...new Set([...outdated, ...touched])]
    .filter((name): name is string => name !== undefined)
    .filter((name) => listedNames.has(name))
    .sort();
  const manifests = new Map<
    string,
    { readonly bytes: Buffer; readonly manifest: PackManifest }
  >();
  for (const name of updated) {
    const staged = `packs/${name}/${stagedNameFor("pack.json")}`;
    if (!plan.staged.has(staged)) continue;
    const bytes = readStaged(targetDir, plan, staged);
    manifests.set(name, { bytes, manifest: parseManifest(bytes, name) });
  }
  const now = (deps.now ?? (() => new Date()))().toISOString();
  const ctx: PackContext = {
    judged,
    disk,
    targetDir,
    cliVersion: plan.cliVersion,
    installedAt: now,
  };
  const ledgerText =
    ledger === undefined || updated.length === 0
      ? undefined
      : `${JSON.stringify(
          {
            ...ledger,
            packs: listed.map((entry) => {
              const name = nameOf(entry);
              return name !== undefined &&
                isRecord(entry) &&
                updated.includes(name)
                ? rerecord(entry, outdated.has(name), manifests.get(name), ctx)
                : entry;
            }),
          },
          null,
          2,
        )}\n`;
  const lockText = serializeLock(nextLock(next, previous, judged, now));

  for (const rel of [...baseWrites.keys(), ...baseRemovals]) {
    assertBaseDestination(targetDir, rel);
  }
  assertRecordWriteScope(targetDir, [
    ...baseWrites.keys(),
    ...baseRemovals,
    LOCK_FILE,
    `${LOCK_FILE}${TEMP_SUFFIX}`,
    ...(ledgerText === undefined
      ? []
      : [LEDGER_PATH, `${LEDGER_PATH}${TEMP_SUFFIX}`]),
  ]);
  try {
    for (const rel of baseRemovals) {
      rmSync(inTarget(targetDir, rel), { force: true });
    }
    for (const [rel, bytes] of baseWrites) {
      const path = inTarget(targetDir, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
    if (ledgerText !== undefined) {
      writeAtomically(targetDir, LEDGER_PATH, ledgerText);
    }
    writeAtomically(targetDir, LOCK_FILE, lockText);
  } catch (cause) {
    // The lock was not replaced, so the staging still matches it: a re-run
    // of --record-update alone redoes the whole record.
    throw new Error(
      `--record-update could not finish writing under .groundwork/ (${messageOf(cause)}) -- the lock and ${UPDATE_DIR}/ are unchanged; fix the cause, then ${RERUN_RECORD}`,
      { cause },
    );
  }
  try {
    rmSync(inTarget(targetDir, UPDATE_DIR), { recursive: true });
  } catch (cause) {
    throw new Error(
      `the update is recorded, but ${UPDATE_DIR}/ could not be removed (${messageOf(cause)}) -- remove ${UPDATE_DIR}/ by hand; do not re-run --record-update`,
      { cause },
    );
  }

  console.log(summaryLine(plan, judged));
  if (updated.length > 0) {
    console.log(`re-recorded packs: ${updated.join(", ")}`);
  }
  return 0;
}
