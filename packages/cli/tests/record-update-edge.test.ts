// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `runRecordUpdate` edge cases: a malformed `plan.json` (shape, unsafe paths),
 * a staged pack manifest that is not JSON, an absent file recorded as skipped,
 * and a write-phase I/O failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCK_FILE } from "../src/lock.js";
import { runRecordUpdate } from "../src/record-update.js";
import { CliUsageError } from "../src/usage.js";
import { snapshotTree } from "./add-pack-fixtures.js";
import { chmodIneffective } from "./chmod-ineffective.js";
import {
  LEDGER,
  NOW,
  RUN,
  UPDATE,
  build,
  editPlan,
  has,
  installed,
  lockRecord,
  manifestOf,
  put,
  read,
  readLockOf,
  sha,
} from "./record-update-fixtures.js";
import type { Built, EntrySpec, Spec } from "./record-update-fixtures.js";

const T = "theirs\n";
const O = "ours\n";

const dirs: string[] = [];
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function make(spec: Spec = {}): Built {
  const built = build(spec);
  dirs.push(built.dir);
  return built;
}

const take = (extra: Partial<EntrySpec> = {}): EntrySpec => ({
  path: "p.txt",
  action: "take",
  ours: O,
  theirs: T,
  ...extra,
});

function attempt(built: Built): unknown {
  try {
    runRecordUpdate(
      { targetDir: built.dir },
      { runningVersion: RUN, now: () => NOW },
    );
  } catch (error) {
    return error;
  }
  return undefined;
}

function refused(built: Built): CliUsageError {
  const before = snapshotTree(built.dir);
  const thrown = attempt(built);
  expect(thrown).toBeInstanceOf(CliUsageError);
  expect(snapshotTree(built.dir)).toEqual(before);
  return thrown as CliUsageError;
}

type PlanRecord = Record<string, unknown>;
const firstFile = (plan: PlanRecord): PlanRecord =>
  (plan["files"] as PlanRecord[])[0] as PlanRecord;

describe("runRecordUpdate: a malformed plan.json", () => {
  const cases: readonly [string, (plan: PlanRecord) => void][] = [
    [
      "files is not an array",
      (plan) => {
        plan["files"] = { path: "p.txt" };
      },
    ],
    [
      "an entry's path is not a string",
      (plan) => {
        firstFile(plan)["path"] = 7;
      },
    ],
    [
      "an entry's path holds ..",
      (plan) => {
        firstFile(plan)["path"] = "../escape.txt";
      },
    ],
    [
      "an entry's path is absolute",
      (plan) => {
        firstFile(plan)["path"] = "/etc/passwd";
      },
    ],
    [
      "an entry's renamedTo holds ..",
      (plan) => {
        firstFile(plan)["renamedTo"] = "a/../../escape.txt";
      },
    ],
    [
      "an entry's renamedTo is absolute",
      (plan) => {
        firstFile(plan)["renamedTo"] = "/tmp/escape.txt";
      },
    ],
    [
      "a staged.files entry's staged path holds ..",
      (plan) => {
        const staged = plan["staged"] as { files: PlanRecord[] };
        (staged.files[0] as PlanRecord)["staged"] = "../../outside.staged";
      },
    ],
    [
      "a staged.files entry's staged path is absolute",
      (plan) => {
        const staged = plan["staged"] as { files: PlanRecord[] };
        (staged.files[0] as PlanRecord)["staged"] = "/etc/passwd";
      },
    ],
    [
      "an entry's staged.theirs holds ..",
      (plan) => {
        firstFile(plan)["staged"] = { theirs: "../../outside.staged" };
      },
    ],
  ];

  it.each(cases)(
    "refuses a plan where %s, writing nothing",
    (_name, mutate) => {
      const built = make({ entries: [take()], disk: { "p.txt": T } });
      editPlan(built.dir, mutate);
      refused(built);
      expect(has(built.dir, `${UPDATE}/plan.json`)).toBe(true);
    },
  );
});

describe("runRecordUpdate: a staged pack manifest that is not JSON", () => {
  it("refuses it with a usage error and writes nothing", () => {
    const built = make({
      entries: [take()],
      disk: { "p.txt": T },
      packs: [{ name: "demo", outdated: true }],
      manifests: { demo: manifestOf("demo") },
      ledger: {
        schemaVersion: 1,
        packs: [
          {
            name: "demo",
            installedAt: "2020-01-01T00:00:00.000Z",
            via: "add-pack",
            cliVersion: "0.1.0",
            manifestSha256: sha("old"),
            files: [],
            wiring: { applied: [], skipped: [] },
            dropped: [],
          },
        ],
      },
    });
    const garbage = "this is { not json\n";
    const stagedName = "packs/demo/pack.json.staged";
    put(built.dir, `${UPDATE}/${stagedName}`, garbage);
    editPlan(built.dir, (plan) => {
      const staged = plan["staged"] as { files: PlanRecord[] };
      const item = staged.files.find((f) => f["staged"] === stagedName);
      (item as PlanRecord)["sha256"] = sha(garbage);
    });
    const thrown = refused(built);
    expect(thrown.message).toContain("demo");
    expect(read(built.dir, LEDGER)).toContain('"via": "add-pack"');
  });
});

describe("runRecordUpdate: a file now absent that groundwork's version was meant to change", () => {
  it("records a non-rename entry whose file is absent as skipped, keeping the previous lock record", () => {
    const previous = installed("p.txt", sha("previous base"));
    const built = make({
      entries: [take()],
      prevLock: [previous],
      nextLock: [installed("p.txt", sha(T))],
      packs: [],
    });
    expect(has(built.dir, "p.txt")).toBe(false);

    runRecordUpdate(
      { targetDir: built.dir },
      { runningVersion: RUN, now: () => NOW },
    );

    expect(lockRecord(built.dir, "p.txt")).toEqual(previous);
    expect(lockRecord(built.dir, "p.txt")?.baseSha256).not.toBe(sha(T));
    expect(has(built.dir, ".groundwork/base/p.txt.base")).toBe(false);
    expect(readLockOf(built.dir).files).toHaveLength(1);
    expect(vi.mocked(console.log)).toHaveBeenCalledWith(
      expect.stringContaining("1 skipped"),
    );
    expect(vi.mocked(console.log)).not.toHaveBeenCalledWith(
      expect.stringContaining("applied"),
    );
  });
});

const ledgerEntry = {
  name: "demo",
  installedAt: "2020-01-01T00:00:00.000Z",
  via: "add-pack",
  cliVersion: "0.1.0",
  manifestSha256: sha("old"),
  files: [],
  wiring: { applied: [], skipped: [] },
  dropped: [],
};
const packSpec = (wiring: Record<string, unknown> = {}): Spec => ({
  entries: [take({ source: "pack:demo" })],
  disk: { "p.txt": T },
  base: { "other.txt": "old base" },
  packs: [{ name: "demo", outdated: true }],
  manifests: { demo: manifestOf("demo", wiring) },
  ledger: { schemaVersion: 1, packs: [ledgerEntry] },
});

function run(built: Built): number {
  return runRecordUpdate(
    { targetDir: built.dir },
    { runningVersion: RUN, now: () => NOW },
  );
}

function failure(built: Built, restore: () => void): unknown {
  let thrown: unknown;
  try {
    run(built);
  } catch (error) {
    thrown = error;
  } finally {
    restore();
  }
  return thrown;
}

describe("runRecordUpdate: a write failure before the lock rename", () => {
  it.skipIf(chmodIneffective)(
    "reports how to re-run, keeps the lock and staging, and a re-run equals a clean run",
    () => {
      const built = make(packSpec());
      const clean = make(packSpec());
      run(clean);
      const baseDir = join(built.dir, ".groundwork", "base");
      const lockBefore = read(built.dir, LOCK_FILE);
      chmodSync(baseDir, 0o500);
      const thrown = failure(built, () => {
        chmodSync(baseDir, 0o700);
      });
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(CliUsageError);
      expect((thrown as Error).cause).toBeDefined();
      expect((thrown as Error).message).toContain(
        "fix the cause, then re-run --record-update",
      );
      expect(read(built.dir, LOCK_FILE)).toBe(lockBefore);
      expect(has(built.dir, `${UPDATE}/plan.json`)).toBe(true);

      expect(run(built)).toBe(0);
      expect(read(built.dir, LOCK_FILE)).toBe(read(clean.dir, LOCK_FILE));
      expect(read(built.dir, LEDGER)).toBe(read(clean.dir, LEDGER));
      expect(read(built.dir, ".groundwork/base/p.txt.base")).toBe(
        read(clean.dir, ".groundwork/base/p.txt.base"),
      );
      expect(has(built.dir, UPDATE)).toBe(false);
    },
  );
});

describe("runRecordUpdate: a failure removing the staging after the lock is written", () => {
  it.skipIf(chmodIneffective)(
    "says the update is recorded and to remove .groundwork/update/ by hand",
    () => {
      const built = make(packSpec());
      const files = join(built.dir, UPDATE, "files");
      chmodSync(files, 0o500);
      const thrown = failure(built, () => {
        chmodSync(files, 0o700);
      });
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(CliUsageError);
      expect((thrown as Error).message).toContain("the update is recorded");
      expect((thrown as Error).message).toContain(
        "remove .groundwork/update/ by hand",
      );
      expect(lockRecord(built.dir, "p.txt")?.status).toBe("installed");
    },
  );
});

describe("runRecordUpdate: a staged manifest with a malformed wiring", () => {
  it.each([
    ["a settings event value that is not an array", { settings: { E: {} } }],
    [
      "a hook entry without a hooks array",
      { settings: { E: [{ matcher: "Bash" }] } },
    ],
    [
      "a hook without a string command",
      { settings: { E: [{ hooks: [{ type: "command" }] }] } },
    ],
    [
      "a verifySteps entry without a string id",
      { verifySteps: [{ group: "lint" }] },
    ],
  ])("refuses %s, naming the pack, writing nothing", (_name, wiring) => {
    const built = make(packSpec(wiring));
    const thrown = refused(built);
    expect(thrown.message).toContain("demo");
    expect(thrown.message).toContain("malformed wiring");
  });
});

describe("runRecordUpdate: a symlink inside .groundwork/base", () => {
  it.skipIf(process.platform === "win32")(
    "refuses a symlinked subdirectory on a base path it would write, naming it",
    () => {
      const built = make({
        entries: [take({ path: "sub/p.txt" })],
        disk: { "sub/p.txt": T },
        base: { "other.txt": "old base" },
      });
      const elsewhere = mkdtempSync(join(tmpdir(), "record-update-link-"));
      dirs.push(elsewhere);
      mkdirSync(join(built.dir, ".groundwork", "base"), { recursive: true });
      symlinkSync(elsewhere, join(built.dir, ".groundwork", "base", "sub"));
      const thrown = refused(built);
      expect(thrown.message).toContain("sub");
      expect(existsSync(join(elsewhere, "p.txt.base"))).toBe(false);
    },
  );
});

describe("runRecordUpdate: a write-phase I/O failure", () => {
  it.skipIf(chmodIneffective)(
    "throws a plain Error with a cause and leaves .groundwork/update in place",
    () => {
      const built = make({
        entries: [take()],
        disk: { "p.txt": T },
        base: { "other.txt": "old base" },
      });
      const baseDir = join(built.dir, ".groundwork", "base");
      const lockBefore = read(built.dir, LOCK_FILE);
      chmodSync(baseDir, 0o500);
      let thrown: unknown;
      try {
        try {
          runRecordUpdate(
            { targetDir: built.dir },
            { runningVersion: RUN, now: () => NOW },
          );
        } catch (error) {
          thrown = error;
        }
      } finally {
        chmodSync(baseDir, 0o700);
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(CliUsageError);
      expect((thrown as Error).cause).toBeInstanceOf(Error);
      expect(has(built.dir, `${UPDATE}/plan.json`)).toBe(true);
      expect(read(built.dir, LOCK_FILE)).toBe(lockBefore);
    },
  );
});
