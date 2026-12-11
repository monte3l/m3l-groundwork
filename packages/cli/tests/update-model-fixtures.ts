// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Fixtures of `update-model.property.test.ts`: the replay's pure checks and
 * its model of `/customize update`'s apply step (`bin/lib/replay*.mjs`,
 * untyped, loaded dynamically), a TypeScript mirror of the replay runner's
 * `applyStaged`, a template history with two older releases of two packs, and
 * the generators of the older project the model-based run starts from.
 */
import * as fc from "fast-check";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LOCK_FILE, buildLock, serializeLock } from "../src/lock.js";
import { templateFileHashes } from "../src/pack-installation.js";
import { loadPack } from "../src/packs.js";
import type { TemplateHistory } from "../src/template-history.js";
import { readLockOrThrow } from "./update-classify-fixtures.js";
import {
  ADDED,
  JSON_CONFLICT,
  JSON_MERGE,
  RUNNING,
  TAKE,
  TEXT_MERGE,
  changeLockFiles,
  currentCoreHashes,
  olderProject,
} from "./update-fixtures.js";

export { RUNNING };

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

/** One finding of the replay's pure checks. */
export interface Finding {
  property: string;
  severity: string;
  repo: string;
  command: string;
  message: string;
}

/** One entry of an update's `plan.json`, as far as the model reads it. */
export interface PlanFile {
  path: string;
  source?: string;
  action: string;
  default?: string;
  reason?: string;
  oursSha256?: string | null;
  theirsSha256?: string | null;
  staged?: { theirs?: string; merged?: string };
  renamedTo?: string;
}

/** An update's `plan.json`. */
export interface Plan {
  cliVersion?: string;
  files?: PlanFile[];
  packs?: { name: string; outdated?: boolean }[];
}

/** One file operation the apply model carries out. */
export interface Op {
  entry: PlanFile;
  kind: "write" | "delete" | "rename";
  from?: string;
  target: string;
  merged: boolean;
}

/** A JSON document the record steps read and write. */
export type Doc = Record<string, unknown>;

/** A path-keyed file tree: path to content hash. */
export type Tree = Map<string, string>;

interface ReplayLib {
  checkWriteScope(run: {
    repo: string;
    command: string;
    before: Tree;
    after: Tree;
    allowed: string[];
  }): Finding[];
  checkOutcome(run: {
    repo: string;
    command: string;
    exitCode: number | null;
    stderr: string;
    expected: number[];
    mustAccept: boolean;
  }): Finding[];
  checkClassification(run: {
    repo: string;
    origins: Record<string, string | undefined>;
  }): Finding[];
  checkLedgerTruth(run: {
    repo: string;
    command: string;
    ledger: Doc;
    tree: Tree;
    packs: string[];
  }): Finding[];
  checkLockTruth(run: {
    repo: string;
    command: string;
    lockNext: Doc;
    plan: Plan;
    tree: Tree;
  }): Finding[];
  checkSilentKeeps(run: {
    repo: string;
    command: string;
    plan: Plan;
    history: TemplateHistory;
    lock?: Doc;
    ledger?: Doc;
  }): Finding[];
  checkIdempotence(run: {
    repo: string;
    command: string;
    first: unknown;
    second: unknown;
  }): Finding[];
  finding(
    property: string,
    repo: string,
    command: string,
    message: string,
  ): Finding;
  diffTrees(before: Tree, after: Tree): string[];
  summarize(findings: Finding[]): { failed: boolean };
}

interface ApplyLib {
  POLICIES: readonly ("defaults" | "theirs")[];
  recordRule(updateMd: string): string;
  planApply(plan: Plan, policy: string): { ops: Op[]; problems: string[] };
  nextLock(input: {
    lockNext: unknown;
    previousLock: unknown;
    plan: Plan;
    ops: Op[];
    now: string;
  }): Doc;
  nextLedger(input: {
    ledger: Doc | undefined;
    plan: Plan;
    ops: Op[];
    rule: string;
    diskHash: (path: string) => string | undefined;
    manifestSha256: (name: string) => string | undefined;
    now: string;
  }): Doc | undefined;
  checkAppliedRecords(run: {
    repo: string;
    command: string;
    lock: Doc;
    ledger: Doc | undefined;
    ops: Op[];
    tree: Tree;
  }): Finding[];
  checkRecheck(run: {
    repo: string;
    command: string;
    plan: Plan;
    ops: Op[];
  }): Finding[];
}

const binLib = (name: string): string =>
  pathToFileURL(join(repoRoot, "bin", "lib", name)).href;

/** `bin/lib/replay.mjs`: the replay's G1-G7 checks. */
export const replay = (await import(binLib("replay.mjs"))) as ReplayLib;

/** `bin/lib/replay-apply.mjs`: the model of the skill's apply and record. */
export const replayApply = (await import(
  binLib("replay-apply.mjs")
)) as ApplyLib;

/** The record rule the plugin's own `update.md` states. */
export const RECORD_RULE = replayApply.recordRule(
  readFileSync(
    join(repoRoot, "packages", "plugin", "skills", "customize", "update.md"),
    "utf8",
  ),
);

export const REPO = "model";

/** sha256 hex of `data`. */
function sha(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Every file under `dir`, `.git` excluded, as project path to hash. */
export function snapshotTree(dir: string): Tree {
  const tree: Tree = new Map();
  const walk = (abs: string): void => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const path = join(abs, entry.name);
      const rel = relative(dir, path).split("\\").join("/");
      if (rel === ".git") continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) tree.set(rel, sha(readFileSync(path)));
    }
  };
  walk(dir);
  return tree;
}

/** A JSON file, `undefined` when absent; throws when it does not parse. */
export function readJson(path: string): Doc | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as Doc;
}

/**
 * Why the staging in `dir` cannot be applied, the way the skill would stop
 * before writing anything (mirrors `bin/replay.mjs`'s `applyProblems`).
 */
function applyProblems(dir: string, ops: readonly Op[]): string[] {
  const staging = join(dir, ".groundwork", "update");
  const problems: string[] = [];
  const documents: [string, string, boolean][] = [
    [join(staging, "lock-next.json"), "lock-next.json", true],
    [join(dir, ".groundwork", "groundwork.lock.json"), "the lock", true],
    [join(dir, ".groundwork", "installed-packs.json"), "the ledger", false],
  ];
  for (const [path, label, required] of documents) {
    try {
      if (readJson(path) === undefined && required)
        problems.push(`${label} is missing or not valid JSON`);
    } catch {
      problems.push(`${label} is missing or not valid JSON`);
    }
  }
  const inside = (root: string, path: string): boolean => {
    const rel = relative(root, join(root, ...path.split("/")));
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  for (const op of ops) {
    for (const path of [op.entry.path, op.target])
      if (!inside(dir, path))
        problems.push(`the plan names a path outside the project: ${path}`);
    if (op.kind === "delete") continue;
    const from = op.from ?? "";
    if (!inside(staging, from))
      problems.push(
        `the plan names a staged path outside the staging: ${from}`,
      );
    else if (
      !statSync(join(staging, ...from.split("/")), {
        throwIfNoEntry: false,
      })?.isFile()
    )
      problems.push(`the staged file for ${op.entry.path} is missing: ${from}`);
  }
  return problems;
}

/** What {@link applyStaged} wrote, or why it applied nothing. */
export interface Applied {
  problems: string[];
  lock?: Doc;
  ledger?: Doc | undefined;
}

/**
 * Carries out `ops` in `dir` from its staging, then writes the lock and the
 * ledger the skill's Record step would, and removes the staging. This
 * mirrors `applyProblems` and `applyStaged` in `bin/replay.mjs` (the source
 * it is ported from: keep the two in step; `bin/` is outside this suite's
 * scope, so the runner's copy is not shared). Applies nothing and returns `problems`
 * when {@link applyProblems} finds any.
 */
export function applyStaged(
  dir: string,
  input: { plan: Plan; ops: Op[]; rule: string; now: string },
): Applied {
  const { plan, ops, rule, now } = input;
  const problems = applyProblems(dir, ops);
  if (problems.length > 0) return { problems };
  const staging = join(dir, ".groundwork", "update");
  const abs = (path: string): string => join(dir, ...path.split("/"));
  for (const op of ops) {
    if (op.kind === "delete" || op.kind === "rename")
      rmSync(abs(op.entry.path), { force: true });
    if (op.kind === "delete") continue;
    mkdirSync(dirname(abs(op.target)), { recursive: true });
    cpSync(join(staging, ...(op.from ?? "").split("/")), abs(op.target));
  }
  const lockPath = join(dir, ".groundwork", "groundwork.lock.json");
  const ledgerPath = join(dir, ".groundwork", "installed-packs.json");
  const lock = replayApply.nextLock({
    lockNext: readJson(join(staging, "lock-next.json")),
    previousLock: readJson(lockPath),
    plan,
    ops,
    now,
  });
  const ledger = replayApply.nextLedger({
    ledger: readJson(ledgerPath),
    plan,
    ops,
    rule,
    diskHash: (path) =>
      existsSync(abs(path)) ? sha(readFileSync(abs(path))) : undefined,
    manifestSha256: (name) => {
      const manifest = join(staging, "packs", name, "pack.json.staged");
      return existsSync(manifest) ? sha(readFileSync(manifest)) : undefined;
    },
    now,
  });
  writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
  if (ledger !== undefined)
    writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
  rmSync(staging, { recursive: true, force: true });
  return { problems: [], lock, ledger };
}

/** The packs the model installs, registers and updates. */
export const PACKS = ["statusline", "quality"] as const;
export type PackName = (typeof PACKS)[number];

/** The older releases of the packs the template history records. */
export const OLD_RELEASES = ["1.5.0", "1.6.0"] as const;
export type OldRelease = (typeof OLD_RELEASES)[number];

/** The text a pack file had in `release`: the current text, headed by a marker. */
export function oldPackText(
  path: string,
  current: string,
  release: string,
): string {
  if (path.endsWith(".json")) {
    const doc = JSON.parse(current) as Doc;
    return `${JSON.stringify({ olderRelease: release, ...doc }, null, 2)}\n`;
  }
  return `// release ${release}\n${current}`;
}

/** `text` with a local edit the owner made, far from {@link oldPackText}'s. */
export function tailored(path: string, text: string): string {
  if (path.endsWith(".json")) {
    const doc = JSON.parse(text) as Doc;
    return `${JSON.stringify({ ...doc, localEdit: true }, null, 2)}\n`;
  }
  return `${text}\n// local edit\n`;
}

/** A pack's files at the running CLI, path to text, sorted by path. */
export function currentPackFiles(name: PackName): Record<string, string> {
  const { filesDir } = loadPack(name);
  return Object.fromEntries(
    Object.keys(templateFileHashes(filesDir))
      .sort()
      .map((path) => [
        path,
        readFileSync(join(filesDir, ...path.split("/")), "utf8"),
      ]),
  );
}

/**
 * A template history with the 1.0.0 core, and the older releases of every
 * pack: their files are the running copies headed by a marker. Each hash has
 * its text as a blob, so a text merge has a base. The running release is
 * absent, as in the shipped history.
 */
export function modelHistory(): TemplateHistory {
  const core = currentCoreHashes();
  delete core[ADDED];
  core[TAKE] = sha("older: true\n");
  const blobs: Record<string, string> = {
    [sha("older: true\n")]: "older: true\n",
  };
  const versions: Record<string, TemplateHistory["versions"][string]> = {
    "1.0.0": { core, packs: {} },
  };
  for (const release of OLD_RELEASES) {
    const packs: Record<
      string,
      { manifest: string; files: Record<string, string> }
    > = {};
    for (const name of PACKS) {
      const files: Record<string, string> = {};
      for (const [path, current] of Object.entries(currentPackFiles(name))) {
        const text = oldPackText(path, current, release);
        files[path] = sha(text);
        blobs[sha(text)] = text;
      }
      packs[name] = { manifest: sha(`${name} ${release}`), files };
    }
    versions[release] = { core, packs };
  }
  return { schemaVersion: 1, versions, blobs };
}

/** What the owner did to a file before the run starts. */
export type FileOp = "pristine" | "tailor" | "delete";
/** What the owner did to a core file: `keep` also marks it kept in the lock. */
export type CoreOp = "none" | "tailor" | "delete" | "keep";

/** One pack as the project starts with it. */
export interface PackStart {
  /** The release whose copy of the pack's files the project holds. */
  copy: "current" | OldRelease;
  /** Whether `--register-pack` has already recorded it in the ledger. */
  registered: boolean;
  /** What the owner did to each file, by index in path order. */
  files: FileOp[];
}

/** The older project a run starts from. */
export interface Start {
  /** The lock's origin: bootstrapped or adopted. */
  origin: "fresh" | "adopt";
  core: Record<string, CoreOp>;
  packs: Partial<Record<PackName, PackStart>>;
}

/** The core files the owner may have tailored, kept or deleted. */
export const CORE_PATHS = [TAKE, TEXT_MERGE, JSON_MERGE, JSON_CONFLICT];

/**
 * File-op slots per pack: the largest pack in the model (statusline) ships
 * six files, and `materialize` indexes the slots by file position (modulo),
 * so a smaller pack simply uses the first slots.
 */
export const FILE_SLOTS = 6;

const packStart = fc
  .record({
    copy: fc.constantFrom<PackStart["copy"]>("current", ...OLD_RELEASES),
    registered: fc.boolean(),
    files: fc.array(
      fc.constantFrom<FileOp>("pristine", "pristine", "tailor", "delete"),
      { minLength: FILE_SLOTS, maxLength: FILE_SLOTS },
    ),
  })
  // A pack with every file deleted is not a pack the project has.
  .map((pack): PackStart => ({
    ...pack,
    files: pack.files.map((op, i) =>
      i === 0 && op === "delete" ? "pristine" : op,
    ),
  }));

/** Which older project a run starts from. */
export const startArb: fc.Arbitrary<Start> = fc.record({
  origin: fc.constantFrom<Start["origin"]>("fresh", "adopt"),
  core: fc.record(
    Object.fromEntries(
      CORE_PATHS.map((path) => [
        path,
        fc.constantFrom<CoreOp>("none", "none", "tailor", "delete", "keep"),
      ]),
    ),
  ),
  packs: fc.record(
    {
      statusline: packStart,
      quality: packStart,
    },
    { requiredKeys: [] },
  ),
});

/** Builds the older project once: core base 1.0.0, one change per category. */
export function buildBaseProject(root: string): string {
  const project = join(root, "base");
  olderProject(project, join(root, "pristine"));
  return project;
}

/**
 * Copies `base` to `dir` and applies `start` to it: the owner's edits to core
 * files, the lock's origin, and each pack's files (written, tailored or
 * deleted, then recorded by the real `--register-pack` when `registered`).
 *
 * @param register runs `--register-pack <name>` in `dir`.
 */
export function materialize(
  base: string,
  dir: string,
  start: Start,
  register: (name: PackName) => void,
): void {
  cpSync(base, dir, { recursive: true });
  for (const [path, op] of Object.entries(start.core)) {
    const file = join(dir, path);
    if (op === "delete") rmSync(file);
    else if (op === "tailor" || op === "keep") {
      writeFileSync(file, tailored(path, readFileSync(file, "utf8")));
      if (op === "keep")
        changeLockFiles(dir, (files) =>
          files.map((f) => (f.path === path ? { ...f, status: "kept" } : f)),
        );
    }
  }
  if (start.origin === "adopt") {
    const lock = readLockOrThrow(dir);
    writeFileSync(
      join(dir, LOCK_FILE),
      serializeLock(
        buildLock({
          baseVersion: lock.baseVersion,
          origin: "adopt",
          tokens: lock.tokens,
          via: lock.via,
          updatedAt: lock.updatedAt,
          skip: lock.skip,
          files: lock.files,
        }),
      ),
    );
  }
  for (const name of PACKS) {
    const pack = start.packs[name];
    if (pack === undefined) continue;
    const current = currentPackFiles(name);
    Object.keys(current).forEach((path, index) => {
      const currentText = current[path] ?? "";
      const text =
        pack.copy === "current"
          ? currentText
          : oldPackText(path, currentText, pack.copy);
      const op = pack.files[index % pack.files.length] ?? "pristine";
      if (op === "delete") return;
      const dest = join(dir, ...path.split("/"));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, op === "tailor" ? tailored(path, text) : text);
    });
    if (pack.registered) register(name);
  }
}
