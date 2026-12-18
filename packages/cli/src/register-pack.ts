// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `m3l-groundwork <dir> --register-pack <name>...`: records packs whose files
 * are already in the project in `.groundwork/installed-packs.json`, so
 * `--check-update` and `--update` compare them. It writes nothing but that
 * ledger (creating `.groundwork/` when absent), atomically, after every check
 * for every named pack has passed. Each entry's `cliVersion` is the release
 * whose files the project's copies match best, by hash or as a template with
 * its tokens filled in ({@link registeredPackVersion}), so a pack copied from
 * an older release is compared from that release, not mistaken for an
 * up-to-date one.
 */
import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { assertDirectoryComponent, assertFileDestination } from "./fs-guard.js";
import { resolveCliVersion } from "./inventory.js";
import { isRecord } from "./merge-json.js";
import {
  LEDGER_PATH,
  LEDGER_SCHEMA_VERSION,
  compareVersions,
  matchesTokenizedTemplate,
  sha256Hex,
  templateFileSources,
} from "./pack-installation.js";
import { describeEntry, projectEntry } from "./project-entry.js";
import {
  listPackNames,
  loadPack,
  packManifestSha256,
  wiringItemNames,
} from "./packs.js";
import type { Pack } from "./packs.js";
import { readMergeableLedger } from "./record-bootstrap.js";
import { loadTemplateHistory, packHashesAt } from "./template-history.js";
import type { TemplateHistory } from "./template-history.js";
import { buildTokens } from "./tokens.js";
import { CliUsageError } from "./usage.js";
import type { CliOptions } from "./main.js";

/** The sibling the ledger is written to before being renamed into place. */
const TEMP_LEDGER_PATH = `${LEDGER_PATH}.tmp`;

/** What a refused destination's message ends with. */
const REGISTER_ADVICE = "fix it, then re-run with --register-pack";

/** Why a pack file absent from the project is recorded in `dropped`. */
const DROPPED_REASON = "not in the project when the pack was registered";

/** Why each wiring item is recorded in `wiring.skipped`. */
const SKIPPED_REASON = "not checked: the pack was registered, not installed";

/**
 * `--register-pack`'s write-scope invariant: every path is the installed-packs
 * ledger itself or the temporary sibling it is written through, resolved
 * against `targetDir` (`paths` may be absolute or relative to it). Lexical
 * only: symlinked components are refused before the write (`fs-guard.ts`).
 *
 * @throws `AssertionError` naming the first path outside the scope.
 *
 * @example
 * ```ts
 * import { assertRegisterPackWriteScope } from "./register-pack.js";
 * assertRegisterPackWriteScope("/work/app", [".groundwork/installed-packs.json"]); // ok
 * assertRegisterPackWriteScope("/work/app", ["package.json"]); // throws
 * ```
 */
export function assertRegisterPackWriteScope(
  targetDir: string,
  paths: readonly string[],
): void {
  const allowed = new Set(
    [LEDGER_PATH, TEMP_LEDGER_PATH].map((path) => resolve(targetDir, path)),
  );
  for (const path of paths) {
    const resolved = resolve(targetDir, path);
    assert.ok(
      allowed.has(resolved),
      `register-pack mode wrote outside its scope: ${resolved}`,
    );
  }
}

/** `record`'s own value for `key`, or `undefined` when it has none. */
function ownValue(
  record: Readonly<Record<string, string>>,
  key: string,
): string | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** {@link registeredPackVersion}'s input. */
interface PackVersionInput {
  readonly name: string;
  /** Project path to the sha256 of each pack file the project has. */
  readonly present: Readonly<Record<string, string>>;
  /** Project path to the UTF-8 text of each file in `present`. */
  readonly contents: Readonly<Record<string, string>>;
  /** Project path to the sha256 of each raw template of the running pack. */
  readonly running: Readonly<Record<string, string>>;
  /** Raw template text of the running pack's files, keyed by its sha256. */
  readonly runningBlobs: Readonly<Record<string, string>>;
  readonly runningVersion: string;
  readonly history: TemplateHistory | undefined;
}

/**
 * How many present files match `candidate` (project path to raw template
 * sha256). A file matches when its hash is equal, or when `blobs` holds the
 * template's text and the file is that text with its tokens filled in. The
 * token values are not checked: the project may have been renamed since.
 */
function matchCount(
  { present, contents }: Pick<PackVersionInput, "present" | "contents">,
  candidate: Readonly<Record<string, string>>,
  blobs: Readonly<Record<string, string>>,
): number {
  // Only the keys are used, so the name given here does not matter.
  const tokenKeys = Object.keys(buildTokens(""));
  return Object.entries(present).filter(([path, sha256]) => {
    const expected = ownValue(candidate, path);
    if (expected === undefined) return false;
    if (expected === sha256) return true;
    const template = ownValue(blobs, expected);
    const actual = ownValue(contents, path);
    return (
      template !== undefined &&
      actual !== undefined &&
      matchesTokenizedTemplate(template, actual, tokenKeys)
    );
  }).length;
}

/** True when `version` is a plain `x.y.z` release `compareVersions` can order. */
function isPlainVersion(version: string): boolean {
  return compareVersions(version, version) !== undefined;
}

/**
 * {@link registeredPackVersion}'s choice together with its score (`top`, the
 * number of present files the chosen candidate matches); `top` is 0 when no
 * candidate matches any present file.
 */
function scorePackVersion(input: PackVersionInput): {
  readonly version: string;
  readonly top: number;
} {
  const { name, running, runningBlobs, runningVersion, history } = input;
  let best = runningVersion;
  let top = matchCount(input, running, runningBlobs);
  if (history === undefined) return { version: best, top };
  const older = Object.keys(history.versions)
    .filter((version) => {
      const order = compareVersions(version, runningVersion);
      return order !== undefined && order < 0;
    })
    .sort((a, b) => compareVersions(a, b) ?? 0);
  for (const version of older) {
    const recorded = packHashesAt(history, version, name);
    if (recorded === undefined) continue;
    const score = matchCount(input, recorded.files, history.blobs);
    // Strictly greater: an equal later release never displaces an older
    // one, nor the running version (which was scored first).
    if (score > top) {
      best = version;
      top = score;
    }
  }
  return { version: best, top };
}

/**
 * The release a registered pack's project copies match best, for its ledger
 * entry's `cliVersion`. The candidates are the running CLI's own pack
 * (`running`, as `runningVersion`) and every plain `x.y.z` release in
 * `history` older than `runningVersion` that records the pack. Each scores the
 * number of `present` files that match it. A file matches when its sha256
 * equals the candidate's hash for that path. It also matches when the
 * candidate's raw template text is known (in `runningBlobs` for the running
 * pack, in `history.blobs` for a release) and the file's text in `contents` is
 * that template with any value in place of each token
 * ({@link matchesTokenizedTemplate}). Any value is accepted because a project
 * may have changed its name since the install. A template whose text is not
 * stored is compared by hash only. The result is
 * `runningVersion` when `history` is undefined, nothing matches, or the
 * running pack scores as high as any release; otherwise the oldest release
 * with the top score (ties go to the oldest, as `--update`'s base inference
 * does: over-reporting an update beats a false "up to date"). Pure; never
 * throws.
 *
 * @example
 * ```ts
 * import { registeredPackVersion } from "./register-pack.js";
 * const version = registeredPackVersion({
 *   name: "quality",
 *   present: { "a.txt": "o1" },
 *   contents: { "a.txt": "name: acme\n" },
 *   running: { "a.txt": "r1" },
 *   runningBlobs: { r1: "project: __PROJECT_NAME__\n" },
 *   runningVersion: "1.8.2",
 *   history: undefined,
 * }); // "1.8.2": no history, nothing older to match
 * ```
 */
export function registeredPackVersion(input: PackVersionInput): string {
  return scorePackVersion(input).version;
}

/** One pack's new ledger entry, as written. */
interface RegisteredEntry {
  readonly name: string;
  readonly installedAt: string;
  readonly via: "register";
  readonly cliVersion: string;
  readonly manifestSha256: string;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  readonly wiring: {
    readonly applied: readonly string[];
    readonly skipped: readonly {
      readonly item: string;
      readonly reason: string;
    }[];
  };
  readonly dropped: readonly {
    readonly path: string;
    readonly reason: string;
  }[];
}

/** Native-separator absolute path of a `/`-separated project-relative one. */
function inTarget(targetDir: string, relPath: string): string {
  return join(targetDir, ...relPath.split("/"));
}

/**
 * Refuses a target that is missing or not a directory, as a usage error. Any
 * other `stat` failure (a permission error, say) propagates unwrapped: it is
 * not a fact about the invocation.
 */
function assertTargetDirectory(targetDir: string): void {
  const stats = statSync(targetDir, { throwIfNoEntry: false });
  if (stats?.isDirectory() !== true) {
    throw new CliUsageError(
      `${targetDir} is not an existing directory -- --register-pack records packs already in an existing project`,
    );
  }
}

/** Loads a pack by name; an unknown name is a usage error listing the available ones. */
function resolveRegisterPack(name: string, available: readonly string[]): Pack {
  if (!available.includes(name)) {
    throw new CliUsageError(
      `unknown pack "${name}" (available: ${available.join(", ")})`,
    );
  }
  return loadPack(name);
}

/** The own string `name` of each ledger entry that has one. */
function ledgerNames(packs: readonly unknown[]): Set<string> {
  const names = new Set<string>();
  for (const entry of packs) {
    const name: unknown =
      isRecord(entry) && Object.hasOwn(entry, "name")
        ? entry["name"]
        : undefined;
    if (typeof name === "string") names.add(name);
  }
  return names;
}

/** A file's sha256 and UTF-8 text, both from one read of its bytes. */
interface FileSnapshot {
  readonly sha256: string;
  readonly text: string;
}

/** The {@link FileSnapshot} of the file at `path`; throws the raw `fs` error. */
function snapshotFile(path: string): FileSnapshot {
  const bytes = readFileSync(path);
  return { sha256: sha256Hex(bytes), text: bytes.toString("utf8") };
}

/**
 * The current sha256 and text of `rel` in the project, or `undefined` when it
 * is absent. Anything but a regular file reached without a symlink is an
 * `Error` naming `rel`.
 */
function projectFileSnapshot(
  targetDir: string,
  packName: string,
  rel: string,
): FileSnapshot | undefined {
  const entry = projectEntry(targetDir, rel);
  if (entry.kind === "absent") return undefined;
  if (entry.kind !== "file") {
    throw new Error(
      `cannot register pack "${packName}": ${describeEntry(rel, entry)}; ${REGISTER_ADVICE}`,
    );
  }
  try {
    return snapshotFile(inTarget(targetDir, rel));
  } catch (cause) {
    throw new Error(
      `cannot register pack "${packName}": ${rel} could not be read -- ${REGISTER_ADVICE}`,
      { cause },
    );
  }
}

/**
 * `pack`'s ledger entry from the project as it is: each file the pack ships
 * that is a regular file in the project, by its current sha256; each absent
 * one as dropped; every wiring item as skipped. Its `cliVersion` is the
 * release those files match best, by hash or as a template with its tokens
 * filled in ({@link registeredPackVersion}), and `matchedNone` is true when no
 * candidate matches any of them. Each project file and each of the pack's
 * templates is read once, so a hash and its text always agree.
 */
function planEntry(
  targetDir: string,
  pack: Pack,
  now: string,
  runningVersion: string,
  history: TemplateHistory | undefined,
): { readonly entry: RegisteredEntry; readonly matchedNone: boolean } {
  const { manifest } = pack;
  const files: { path: string; sha256: string }[] = [];
  const dropped: { path: string; reason: string }[] = [];
  const running: Record<string, string> = {};
  const runningBlobs: Record<string, string> = {};
  for (const [path, source] of Object.entries(
    templateFileSources(pack.filesDir),
  )) {
    const template = snapshotFile(source);
    running[path] = template.sha256;
    runningBlobs[template.sha256] = template.text;
  }
  const present: Record<string, string> = {};
  const contents: Record<string, string> = {};
  for (const path of Object.keys(running).sort()) {
    const snapshot = projectFileSnapshot(targetDir, manifest.name, path);
    if (snapshot === undefined) {
      dropped.push({ path, reason: DROPPED_REASON });
    } else {
      files.push({ path, sha256: snapshot.sha256 });
      present[path] = snapshot.sha256;
      contents[path] = snapshot.text;
    }
  }
  if (files.length === 0) {
    throw new Error(
      `nothing of pack "${manifest.name}" is in the project -- install it with --add-pack ${manifest.name} instead`,
    );
  }
  const { version, top } = scorePackVersion({
    name: manifest.name,
    present,
    contents,
    running,
    runningBlobs,
    runningVersion,
    history,
  });
  const entry: RegisteredEntry = {
    name: manifest.name,
    installedAt: now,
    via: "register",
    cliVersion: version,
    manifestSha256: packManifestSha256(manifest),
    files,
    wiring: {
      applied: [],
      skipped: wiringItemNames(manifest.wiring).map((item) => ({
        item,
        reason: SKIPPED_REASON,
      })),
    },
    dropped,
  };
  return { entry, matchedNone: top === 0 };
}

/**
 * The tail of a pack's `registered` line saying which release it was recorded
 * as: an older release its files match, none (when the history was matched
 * against but no candidate matches any present file), or nothing.
 */
function versionSuffix(
  cliVersion: string,
  runningVersion: string,
  matchedNone: boolean,
  matchedHistory: boolean,
): string {
  if (cliVersion !== runningVersion) {
    return `; its files match release ${cliVersion}`;
  }
  if (matchedHistory && matchedNone) {
    return `; its files match no recorded release (recorded as ${runningVersion})`;
  }
  return "";
}

/** The `note:` line about how the history was (not) used, if any. */
function historyNote(
  loaded: ReturnType<typeof loadTemplateHistory>,
  runningVersion: string,
): string | undefined {
  if ("note" in loaded) {
    return `note: ${loaded.note}; packs were registered as ${runningVersion}`;
  }
  if (!isPlainVersion(runningVersion)) {
    return `note: CLI version ${runningVersion} is not a plain release -- packs were registered as ${runningVersion} without matching the template history`;
  }
  return undefined;
}

/** `count` and `noun`, pluralised with an `s` unless `count` is 1. */
function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/** Writes `text` to the ledger through a temporary sibling and a rename; on failure the sibling is removed and the error rethrown. */
function writeLedgerAtomically(targetDir: string, text: string): void {
  const temp = inTarget(targetDir, TEMP_LEDGER_PATH);
  mkdirSync(inTarget(targetDir, ".groundwork"), { recursive: true });
  try {
    writeFileSync(temp, text);
    renameSync(temp, inTarget(targetDir, LEDGER_PATH));
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best effort: the write/rename failure above is the error to report.
    }
    throw error;
  }
}

/**
 * Records every pack in `options.registerPacks` (sorted, de-duplicated by
 * `parseArgs`) in `<targetDir>/.groundwork/installed-packs.json`, then prints
 * one line per pack and the commit hint. Each entry (`via: "register"`) lists
 * the pack's files present in the project by their current sha256 (a
 * tailored file is recorded as it is), the absent ones as `dropped`, and every
 * wiring item as skipped, unchecked. Existing top-level keys and entries are
 * kept; new entries are appended in name order.
 *
 * Each entry's `cliVersion` is the release its present files match best
 * against the shipped template history, by hash or as a template with its
 * tokens filled in under any project name ({@link registeredPackVersion}): the
 * running CLI's version unless an older release matches strictly more of
 * them, in which case its `registered` line ends with
 * `; its files match release <version>`. When no present file matches the
 * running copy nor any eligible older release, the line instead ends with
 * `; its files match no recorded release (recorded as <runningVersion>)`.
 * Two cases skip the matching and print one note after the `registered`
 * lines instead: a history that cannot be loaded
 * (`note: <reason>; packs were registered as <runningVersion>`), and a
 * running version `<v>` that is not a plain `x.y.z` release
 * (`note: CLI version <v> is not a plain release -- packs were registered as <v> without matching the template history`);
 * every pack is then recorded with the running version and no `match`
 * suffix.
 *
 * Every check for every pack runs before the one write, so one bad pack
 * registers none: a missing or non-directory target, an unknown pack or one
 * the ledger already records is a `CliUsageError`; a symlinked or
 * non-directory `.groundwork`, a symlinked or directory ledger path (or its
 * temporary sibling), an invalid existing ledger, a pack file that is a
 * symlink, a directory, behind a symlinked directory or unreadable, or a pack
 * none of whose files is in the project is an `Error`. The ledger is written
 * to a temporary sibling and renamed into place; nothing else in the project
 * is created, changed or removed, bar `.groundwork/` itself when absent.
 *
 * @throws `CliUsageError` or `Error` for the refusals above;
 *   `AssertionError` for a scope violation (a bug); the underlying `fs`
 *   error for a failed write.
 *
 * @example
 * ```ts
 * import { parseArgs } from "./main.js";
 * runRegisterPack(parseArgs(["/work/app", "--register-pack", "quality"]));
 * ```
 */
export function runRegisterPack(options: CliOptions): void {
  const { targetDir } = options;
  assertTargetDirectory(targetDir);
  const names = [...new Set(options.registerPacks)].sort();
  const available = listPackNames();
  const packs = names.map((name) => resolveRegisterPack(name, available));

  assertDirectoryComponent(inTarget(targetDir, ".groundwork"), REGISTER_ADVICE);
  assertFileDestination(inTarget(targetDir, LEDGER_PATH), REGISTER_ADVICE);
  assertFileDestination(inTarget(targetDir, TEMP_LEDGER_PATH), REGISTER_ADVICE);
  const existing = readMergeableLedger(targetDir, "--register-pack");
  const existingPacks: unknown = existing?.["packs"];
  const kept: readonly unknown[] = Array.isArray(existingPacks)
    ? (existingPacks as unknown[])
    : [];
  const recorded = ledgerNames(kept);
  for (const name of names) {
    if (recorded.has(name)) {
      throw new CliUsageError(
        `pack "${name}" is already recorded in ${targetDir}'s ${LEDGER_PATH} -- to reinstall it, run --add-pack ${name} --reinstall`,
      );
    }
  }

  const now = new Date().toISOString();
  const runningVersion = resolveCliVersion();
  const loaded = loadTemplateHistory();
  const history = "history" in loaded ? loaded.history : undefined;
  const planned = packs.map((pack) =>
    planEntry(targetDir, pack, now, runningVersion, history),
  );
  const ledger = {
    ...existing,
    schemaVersion: LEDGER_SCHEMA_VERSION,
    packs: [...kept, ...planned.map(({ entry }) => entry)],
  };
  assertRegisterPackWriteScope(targetDir, [LEDGER_PATH, TEMP_LEDGER_PATH]);
  writeLedgerAtomically(targetDir, `${JSON.stringify(ledger, null, 2)}\n`);

  const matchedHistory =
    history !== undefined && isPlainVersion(runningVersion);
  for (const { entry, matchedNone } of planned) {
    const dropped =
      entry.dropped.length > 0
        ? `, ${String(entry.dropped.length)} not in the project (recorded as dropped)`
        : "";
    const suffix = versionSuffix(
      entry.cliVersion,
      runningVersion,
      matchedNone,
      matchedHistory,
    );
    console.log(
      `registered ${entry.name}: ${counted(entry.files.length, "file")} recorded${dropped}${suffix}`,
    );
  }
  const note = historyNote(loaded, runningVersion);
  if (note !== undefined) console.log(note);
  console.log(
    `next: commit ${LEDGER_PATH} so every clone knows which packs the project has`,
  );
}
