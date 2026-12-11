// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `m3l-groundwork <dir> --register-pack <name>...`: records packs whose files
 * are already in the project in `.groundwork/installed-packs.json`, so
 * `--check-update` and `--update` compare them. It writes nothing but that
 * ledger (creating `.groundwork/` when absent), atomically, after every check
 * for every named pack has passed.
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
  sha256Hex,
  templateFileHashes,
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

/**
 * The current sha256 of `rel` in the project, or `undefined` when it is
 * absent. Anything but a regular file reached without a symlink is an
 * `Error` naming `rel`.
 */
function projectFileSha256(
  targetDir: string,
  packName: string,
  rel: string,
): string | undefined {
  const entry = projectEntry(targetDir, rel);
  if (entry.kind === "absent") return undefined;
  if (entry.kind !== "file") {
    throw new Error(
      `cannot register pack "${packName}": ${describeEntry(rel, entry)}; ${REGISTER_ADVICE}`,
    );
  }
  try {
    return sha256Hex(readFileSync(inTarget(targetDir, rel)));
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
 * one as dropped; every wiring item as skipped.
 */
function planEntry(
  targetDir: string,
  pack: Pack,
  now: string,
  cliVersion: string,
): RegisteredEntry {
  const { manifest } = pack;
  const files: { path: string; sha256: string }[] = [];
  const dropped: { path: string; reason: string }[] = [];
  const paths = Object.keys(templateFileHashes(pack.filesDir)).sort();
  for (const path of paths) {
    const sha256 = projectFileSha256(targetDir, manifest.name, path);
    if (sha256 === undefined) dropped.push({ path, reason: DROPPED_REASON });
    else files.push({ path, sha256 });
  }
  if (files.length === 0) {
    throw new Error(
      `nothing of pack "${manifest.name}" is in the project -- install it with --add-pack ${manifest.name} instead`,
    );
  }
  return {
    name: manifest.name,
    installedAt: now,
    via: "register",
    cliVersion,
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
  const cliVersion = resolveCliVersion();
  const entries = packs.map((pack) =>
    planEntry(targetDir, pack, now, cliVersion),
  );
  const ledger = {
    ...existing,
    schemaVersion: LEDGER_SCHEMA_VERSION,
    packs: [...kept, ...entries],
  };
  assertRegisterPackWriteScope(targetDir, [LEDGER_PATH, TEMP_LEDGER_PATH]);
  writeLedgerAtomically(targetDir, `${JSON.stringify(ledger, null, 2)}\n`);

  for (const entry of entries) {
    const dropped =
      entry.dropped.length > 0
        ? `, ${String(entry.dropped.length)} not in the project (recorded as dropped)`
        : "";
    console.log(
      `registered ${entry.name}: ${counted(entry.files.length, "file")} recorded${dropped}`,
    );
  }
  console.log(
    `next: commit ${LEDGER_PATH} so every clone knows which packs the project has`,
  );
}
