// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Shared fixtures of the `--record-update` suites: a hand-written, valid
 * `.groundwork/update/` staging (with correct hashes) over a project whose
 * files are already in their after-the-apply state.
 */
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildLock, LOCK_FILE, parseLock, serializeLock } from "../src/lock.js";
import type { Lock, LockFile } from "../src/lock.js";

export const RUN = "99.0.0";
export const OLD = "1.0.0";
export const NOW = new Date("2031-02-03T04:05:06.000Z");
export const NOW_ISO = NOW.toISOString();
export const LEDGER = ".groundwork/installed-packs.json";
export const UPDATE = ".groundwork/update";

export const sha = (data: string): string =>
  createHash("sha256").update(data).digest("hex");

/** One plan entry. `ours`/`theirs` are contents; `null` means absent. */
export interface EntrySpec {
  readonly path: string;
  readonly source?: string;
  readonly action: string;
  readonly default?: "apply" | "ask" | "skip";
  readonly ours?: string | null;
  readonly theirs?: string | null;
  /** A clean merge result, staged under `merged/` (an action `merge` entry). */
  readonly merged?: string;
  readonly renamedTo?: string;
}

export interface Spec {
  readonly entries?: readonly EntrySpec[];
  /** Project files as they are AFTER the apply. */
  readonly disk?: Readonly<Record<string, string>>;
  readonly prevLock?: readonly LockFile[];
  readonly nextLock?: readonly LockFile[];
  readonly packs?: readonly { name: string; outdated: boolean }[];
  /** Staged `packs/<name>/pack.json.staged`, as manifest objects. */
  readonly manifests?: Readonly<Record<string, unknown>>;
  readonly ledger?: unknown;
  /** Existing `.groundwork/base/<path>.base` contents, by path. */
  readonly base?: Readonly<Record<string, string>>;
}

export interface Built {
  readonly dir: string;
  readonly plan: Record<string, unknown>;
  readonly manifestBytes: Readonly<Record<string, string>>;
}

export function put(dir: string, rel: string, content: string): void {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

export const read = (dir: string, rel: string): string =>
  readFileSync(join(dir, rel), "utf8");

export const has = (dir: string, rel: string): boolean =>
  existsSync(join(dir, rel));

export const installed = (
  path: string,
  baseSha256: string | null,
  source = "core",
): LockFile => ({ path, source, baseSha256, status: "installed" });

function lockText(
  baseVersion: string,
  updatedAt: string,
  files: readonly LockFile[],
): string {
  return serializeLock(
    buildLock({
      baseVersion,
      origin: "fresh",
      tokens: { PROJECT_NAME: "acme" },
      via: "fresh",
      updatedAt,
      skip: ["README.md"],
      files: [...files],
    }),
  );
}

export const OLD_ISO = "2030-01-01T00:00:00.000Z";

/** A minimal valid pack manifest (the staged one). */
export function manifestOf(
  name: string,
  wiring: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name,
    description: `the ${name} pack`,
    summary: `${name} summary`,
    modes: ["fresh", "adopt"],
    budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
    wiring: { settings: {}, packageScripts: {}, verifySteps: [], ...wiring },
  };
}

/** Builds a project, with a staging, in a fresh temp dir. */
export function build(spec: Spec = {}): Built {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "record-update-")));
  const entries = spec.entries ?? [];
  const staged: { path: string; staged: string; sha256: string }[] = [];
  const stage = (path: string, rel: string, content: string): void => {
    put(dir, `${UPDATE}/${rel}`, content);
    staged.push({ path, staged: rel, sha256: sha(content) });
  };

  for (const [path, content] of Object.entries(spec.disk ?? {})) {
    put(dir, path, content);
  }
  for (const [path, content] of Object.entries(spec.base ?? {})) {
    put(dir, `.groundwork/base/${path}.base`, content);
  }
  const prev = lockText(OLD, OLD_ISO, spec.prevLock ?? []);
  put(dir, LOCK_FILE, prev);
  stage(
    LOCK_FILE,
    "lock-next.json",
    lockText(RUN, OLD_ISO, spec.nextLock ?? []),
  );

  const planFiles = entries.map((entry) => {
    const theirs = entry.theirs;
    const ours = entry.ours ?? null;
    let theirsStaged: string | undefined;
    if (typeof theirs === "string" && entry.action !== "current") {
      theirsStaged = `files/${entry.path}.staged`;
      stage(entry.path, theirsStaged, theirs);
    }
    let mergedStaged: string | undefined;
    if (entry.merged !== undefined) {
      mergedStaged = `merged/${entry.path}.staged`;
      stage(entry.path, mergedStaged, entry.merged);
    }
    return {
      path: entry.path,
      source: entry.source ?? "core",
      action: entry.action,
      default: entry.default ?? "apply",
      reason: "fixture",
      baseSha256: null,
      oursSha256: ours === null ? null : sha(ours),
      theirsSha256: typeof theirs === "string" ? sha(theirs) : null,
      baseFrom: null,
      ...(entry.renamedTo === undefined ? {} : { renamedTo: entry.renamedTo }),
      staged: {
        ...(theirsStaged === undefined ? {} : { theirs: theirsStaged }),
        ...(mergedStaged === undefined ? {} : { merged: mergedStaged }),
      },
    };
  });

  const manifestBytes: Record<string, string> = {};
  for (const [name, manifest] of Object.entries(spec.manifests ?? {})) {
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    manifestBytes[name] = text;
    stage(`packs/${name}/pack.json`, `packs/${name}/pack.json.staged`, text);
  }

  if (spec.ledger !== undefined) {
    put(dir, LEDGER, `${JSON.stringify(spec.ledger, null, 2)}\n`);
  }

  const plan = {
    schemaVersion: 1,
    kind: "m3l-groundwork/update-plan",
    cliVersion: RUN,
    generatedAt: OLD_ISO,
    targetDir: dir,
    origin: "fresh",
    requiredMode: "fresh",
    base: {
      version: OLD,
      source: "lock",
      fetched: false,
      lockSha256: sha(prev),
    },
    tokens: { PROJECT_NAME: "acme" },
    merge: { tool: "none", gitVersion: null },
    files: planFiles,
    packs: (spec.packs ?? []).map((pack) => ({
      ...pack,
      ledgerVersion: null,
      wiring: { added: [], removed: [], changed: [] },
    })),
    migrations: [],
    skill: { status: "current", files: [] },
    summary: {},
    undetermined: [],
    staged: { files: staged },
  };
  put(dir, `${UPDATE}/plan.json`, `${JSON.stringify(plan, null, 2)}\n`);
  return { dir, plan, manifestBytes };
}

/** Rewrites `plan.json` through `change` (staged hashes untouched). */
export function editPlan(
  dir: string,
  change: (plan: Record<string, unknown>) => void,
): void {
  const plan = JSON.parse(read(dir, `${UPDATE}/plan.json`)) as Record<
    string,
    unknown
  >;
  change(plan);
  put(dir, `${UPDATE}/plan.json`, `${JSON.stringify(plan, null, 2)}\n`);
}

export const readLockOf = (dir: string): Lock =>
  parseLock(read(dir, LOCK_FILE));

export const lockRecord = (dir: string, path: string): LockFile | undefined =>
  readLockOf(dir).files.find((file) => file.path === path);

export const readLedger = (dir: string): Record<string, unknown> =>
  JSON.parse(read(dir, LEDGER)) as Record<string, unknown>;

export const basePath = (path: string): string =>
  `.groundwork/base/${path}.base`;
