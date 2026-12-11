// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const binDir = join(repoRoot, "bin");

interface Finding {
  property: string;
  severity: string;
  repo: string;
  command: string;
  message: string;
}

interface PlanFile {
  path: string;
  source?: string;
  action: string;
  default?: string;
  reason?: string;
  baseSha256?: string | null;
  oursSha256?: string | null;
  theirsSha256?: string | null;
  staged?: { theirs?: string; merged?: string } | undefined;
  renamedTo?: string;
}

interface Plan {
  cliVersion?: string;
  files?: PlanFile[];
  packs?: { name: string; outdated?: boolean }[];
}

interface Op {
  entry: PlanFile;
  kind: string;
  from?: string | undefined;
  target: string;
  merged: boolean;
}

interface LockRecord {
  path: string;
  source?: string;
  baseSha256?: string | null;
  status: string;
  [key: string]: unknown;
}

interface Lock {
  schemaVersion?: number;
  updatedAt?: string;
  files?: LockRecord[];
  [key: string]: unknown;
}

interface LedgerPack {
  name: string;
  cliVersion?: string;
  via?: string;
  manifestSha256?: string;
  installedAt?: string;
  files?: { path: string; sha256: string | null }[];
  wiring?: unknown;
  dropped?: (string | { path: string })[];
}

interface Ledger {
  schemaVersion?: number;
  packs?: LedgerPack[];
}

interface ReplayApplyLib {
  POLICIES: readonly string[];
  recordRule(updateMd: string | undefined): string;
  planApply(
    plan: Plan | undefined,
    policy: "defaults" | "theirs",
  ): { ops: Op[]; problems: string[] };
  nextLock(input: {
    lockNext: Lock;
    previousLock?: Lock;
    plan: Plan;
    ops: Op[];
    now: string;
  }): Lock;
  nextLedger(input: {
    ledger?: Ledger | undefined;
    plan: Plan;
    ops: Op[];
    rule: string;
    diskHash: (path: string) => string | undefined;
    manifestSha256: (name: string) => string | undefined;
    now: string;
  }): Ledger | undefined;
  checkAppliedRecords(run: {
    repo: string;
    command: string;
    lock?: Lock;
    ledger?: Ledger | undefined;
    ops: Op[];
    tree: Map<string, string> | Record<string, string>;
  }): Finding[];
  checkRecheck(run: {
    repo: string;
    command: string;
    plan: Plan;
    ops: Op[];
  }): Finding[];
}

const lib = (await import(
  pathToFileURL(join(binDir, "lib", "replay-apply.mjs")).href
)) as ReplayApplyLib;

const repo = "r";
const command = "--update";
const now = "2030-01-01T00:00:00.000Z";
const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const D = "d".repeat(64);

function entry(over: Partial<PlanFile> = {}): PlanFile {
  return {
    path: "a.txt",
    source: "core",
    action: "take",
    default: "apply",
    reason: "upstream changed",
    baseSha256: A,
    oursSha256: A,
    theirsSha256: C,
    staged: { theirs: "theirs/a.txt" },
    ...over,
  };
}

function plan(files: PlanFile[], packs: Plan["packs"] = []): Plan {
  return { cliVersion: "1.9.0", files, packs };
}

function op(over: Partial<Op> = {}): Op {
  const e = over.entry ?? entry();
  return {
    entry: e,
    kind: "write",
    from: "theirs/a.txt",
    target: e.path,
    merged: false,
    ...over,
  };
}

describe("POLICIES", () => {
  it("lists defaults and theirs", () => {
    expect([...lib.POLICIES]).toEqual(["defaults", "theirs"]);
  });
});

describe("recordRule", () => {
  it("reads outdated-and-written from the current update.md", () => {
    const text = readFileSync(
      join(repoRoot, "packages/plugin/skills/customize/update.md"),
      "utf8",
    );
    expect(lib.recordRule(text)).toBe("outdated-and-written");
  });

  it("gives outdated-only when the sentence is missing", () => {
    expect(
      lib.recordRule("Re-record every pack the plan marks outdated."),
    ).toBe("outdated-only");
  });

  it("finds the phrase when it is split across lines", () => {
    expect(lib.recordRule("so `outdated: false`\n  never exempts a pack")).toBe(
      "outdated-and-written",
    );
  });

  it.each([[""], [undefined]])("gives outdated-only for %j", (text) => {
    expect(lib.recordRule(text)).toBe("outdated-only");
  });
});

describe("planApply", () => {
  it("defaults takes only default-apply entries with a changing action", () => {
    const files = [
      entry({ path: "take.txt" }),
      entry({ path: "ask.txt", default: "ask" }),
      entry({ path: "review.txt", action: "review", default: "apply" }),
      entry({ path: "conflict.txt", action: "conflict", default: "ask" }),
      entry({ path: "current.txt", action: "current" }),
      entry({ path: "keep.txt", action: "keep" }),
      entry({ path: "skip.txt", action: "skip" }),
    ];
    const { ops, problems } = lib.planApply(plan(files), "defaults");
    expect(ops.map((o) => o.target)).toEqual(["take.txt"]);
    expect(problems).toEqual([]);
  });

  it("theirs also takes review, conflict and ask-default entries", () => {
    const files = [
      entry({ path: "take.txt" }),
      entry({ path: "ask.txt", default: "ask" }),
      entry({ path: "review.txt", action: "review", default: "ask" }),
      entry({ path: "conflict.txt", action: "conflict", default: "ask" }),
      entry({ path: "current.txt", action: "current" }),
      entry({ path: "keep.txt", action: "keep" }),
      entry({ path: "skip.txt", action: "skip" }),
    ];
    const { ops } = lib.planApply(plan(files), "theirs");
    expect(ops.map((o) => o.target)).toEqual([
      "take.txt",
      "ask.txt",
      "review.txt",
      "conflict.txt",
    ]);
  });

  it.each(["defaults", "theirs"] as const)(
    "%s never applies current, keep or skip",
    (policy) => {
      const files = ["current", "keep", "skip"].map((action) =>
        entry({ path: `${action}.txt`, action }),
      );
      expect(lib.planApply(plan(files), policy).ops).toEqual([]);
    },
  );

  it.each(["review", "conflict"])(
    "theirs turns a %s with theirsSha256 null into a delete",
    (action) => {
      const e = entry({ action, default: "ask", theirsSha256: null });
      const { ops } = lib.planApply(plan([e]), "theirs");
      expect(ops).toEqual([
        { entry: e, kind: "delete", target: "a.txt", merged: false },
      ]);
    },
  );

  it("an explicit delete action is a delete op", () => {
    const e = entry({ action: "delete", theirsSha256: null, staged: {} });
    const { ops, problems } = lib.planApply(plan([e]), "defaults");
    expect(ops).toEqual([
      { entry: e, kind: "delete", target: "a.txt", merged: false },
    ]);
    expect(problems).toEqual([]);
  });

  it("a merge uses the staged merged file when present", () => {
    const e = entry({
      action: "merge",
      staged: { theirs: "theirs/a.txt", merged: "merged/a.txt" },
    });
    const { ops } = lib.planApply(plan([e]), "defaults");
    expect(ops).toEqual([
      {
        entry: e,
        kind: "write",
        from: "merged/a.txt",
        target: "a.txt",
        merged: true,
      },
    ]);
  });

  it("a merge falls back to theirs when no merged file is staged", () => {
    const e = entry({ action: "merge", staged: { theirs: "theirs/a.txt" } });
    const { ops } = lib.planApply(plan([e]), "defaults");
    expect(ops).toEqual([
      {
        entry: e,
        kind: "write",
        from: "theirs/a.txt",
        target: "a.txt",
        merged: false,
      },
    ]);
  });

  it("a non-merge action ignores a staged merged file", () => {
    const e = entry({
      staged: { theirs: "theirs/a.txt", merged: "merged/a.txt" },
    });
    const { ops } = lib.planApply(plan([e]), "defaults");
    expect(ops[0]?.from).toBe("theirs/a.txt");
    expect(ops[0]?.merged).toBe(false);
  });

  it("a rename targets renamedTo and keeps the original path on the entry", () => {
    const e = entry({
      path: "old.txt",
      action: "rename",
      renamedTo: "new.txt",
      staged: { theirs: "theirs/new.txt" },
    });
    const { ops } = lib.planApply(plan([e]), "defaults");
    expect(ops).toEqual([
      {
        entry: e,
        kind: "rename",
        from: "theirs/new.txt",
        target: "new.txt",
        merged: false,
      },
    ]);
  });

  it("a changing entry with no staged file is a problem, not an op", () => {
    const e = entry({ staged: undefined });
    const { ops, problems } = lib.planApply(plan([e]), "defaults");
    expect(ops).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("a.txt");
    expect(problems[0]).toContain("take");
  });

  it("a rename with no renamedTo is a problem, not an op", () => {
    const e = entry({ action: "rename" });
    const { ops, problems } = lib.planApply(plan([e]), "defaults");
    expect(ops).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("renamedTo");
  });

  it("tolerates a missing plan", () => {
    expect(lib.planApply(undefined, "theirs")).toEqual({
      ops: [],
      problems: [],
    });
  });
});

describe("nextLock", () => {
  const lockNext = (files: LockRecord[]): Lock => ({
    schemaVersion: 1,
    files,
  });

  it("records an applied write installed with baseSha256 = theirsSha256 and keeps other fields", () => {
    const e = entry({ source: "pack:p" });
    const result = lib.nextLock({
      lockNext: lockNext([
        {
          path: "a.txt",
          source: "core",
          baseSha256: B,
          status: "modified",
          note: "keep",
        },
      ]),
      plan: plan([e]),
      ops: [op({ entry: e })],
      now,
    });
    expect(result.files).toEqual([
      {
        path: "a.txt",
        source: "pack:p",
        baseSha256: C,
        status: "installed",
        note: "keep",
      },
    ]);
    expect(result.schemaVersion).toBe(1);
  });

  it("sets updatedAt to now", () => {
    expect(
      lib.nextLock({
        lockNext: { updatedAt: "old", files: [] },
        plan: plan([]),
        ops: [],
        now,
      }).updatedAt,
    ).toBe(now);
  });

  it("a delete drops the record", () => {
    const e = entry({ action: "delete", theirsSha256: null });
    const result = lib.nextLock({
      lockNext: lockNext([
        { path: "a.txt", baseSha256: A, status: "installed" },
        { path: "b.txt", baseSha256: A, status: "installed" },
      ]),
      plan: plan([e]),
      ops: [op({ entry: e, kind: "delete", from: undefined })],
      now,
    });
    expect(result.files?.map((f) => f.path)).toEqual(["b.txt"]);
  });

  it("a rename moves the record to renamedTo", () => {
    const e = entry({
      path: "old.txt",
      action: "rename",
      renamedTo: "new.txt",
    });
    const result = lib.nextLock({
      lockNext: lockNext([
        { path: "old.txt", baseSha256: A, status: "installed" },
      ]),
      plan: plan([e]),
      ops: [op({ entry: e, kind: "rename", target: "new.txt" })],
      now,
    });
    expect(result.files).toEqual([
      { path: "new.txt", source: "core", baseSha256: C, status: "installed" },
    ]);
  });

  it("restores the previous record for an apply-default entry that was not applied", () => {
    const e = entry();
    const previous: LockRecord = {
      path: "a.txt",
      source: "core",
      baseSha256: A,
      status: "installed",
    };
    const result = lib.nextLock({
      lockNext: lockNext([{ ...previous, baseSha256: C }]),
      previousLock: lockNext([previous]),
      plan: plan([e]),
      ops: [],
      now,
    });
    expect(result.files).toEqual([previous]);
  });

  it("drops the record of an unapplied apply-default entry with no previous record, and its renamedTo record", () => {
    const e = entry({
      path: "old.txt",
      action: "rename",
      renamedTo: "new.txt",
    });
    const result = lib.nextLock({
      lockNext: lockNext([
        { path: "old.txt", baseSha256: C, status: "installed" },
        { path: "new.txt", baseSha256: C, status: "installed" },
        { path: "other.txt", baseSha256: A, status: "installed" },
      ]),
      plan: plan([e]),
      ops: [],
      now,
    });
    expect(result.files?.map((f) => f.path)).toEqual(["other.txt"]);
  });

  it("leaves a non-apply-default unapplied entry as lock-next had it", () => {
    const e = entry({ default: "ask" });
    const record: LockRecord = {
      path: "a.txt",
      baseSha256: B,
      status: "modified",
    };
    const result = lib.nextLock({
      lockNext: lockNext([record]),
      previousLock: lockNext([{ ...record, baseSha256: A }]),
      plan: plan([e]),
      ops: [],
      now,
    });
    expect(result.files).toEqual([record]);
  });

  it("keeps untouched records in order", () => {
    const e = entry({ path: "b.txt" });
    const records: LockRecord[] = ["a.txt", "b.txt", "c.txt"].map((path) => ({
      path,
      baseSha256: A,
      status: "installed",
    }));
    const result = lib.nextLock({
      lockNext: lockNext(records),
      plan: plan([e]),
      ops: [op({ entry: e })],
      now,
    });
    expect(result.files?.map((f) => f.path)).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
    expect(result.files?.[0]).toEqual(records[0]);
    expect(result.files?.[2]).toEqual(records[2]);
  });
});

describe("nextLedger", () => {
  const disk =
    (files: Record<string, string>) =>
    (path: string): string | undefined =>
      files[path];
  const noManifest = (): string | undefined => undefined;

  it("outdated-only leaves a non-outdated pack's entry alone (M3L-269 regression)", () => {
    const e = entry({
      path: ".claude/statusline.sh",
      source: "pack:statusline",
    });
    const statusline: LedgerPack = {
      name: "statusline",
      cliVersion: "1.8.0",
      via: "add-pack",
      manifestSha256: A,
      files: [{ path: ".claude/statusline.sh", sha256: B }],
      wiring: { applied: ["x"], skipped: [] },
      dropped: [],
    };
    const ledger: Ledger = { schemaVersion: 1, packs: [statusline] };
    const result = lib.nextLedger({
      ledger,
      plan: plan([e], [{ name: "statusline", outdated: false }]),
      ops: [op({ entry: e })],
      rule: "outdated-only",
      diskHash: disk({ ".claude/statusline.sh": C }),
      manifestSha256: noManifest,
      now,
    });
    expect(result).toBe(ledger);
    expect(result?.packs?.[0]?.files).toEqual([
      { path: ".claude/statusline.sh", sha256: B },
    ]);
  });

  it("outdated-only re-records only the outdated packs", () => {
    const eOut = entry({ path: "o.txt", source: "pack:out" });
    const eIn = entry({ path: "i.txt", source: "pack:in" });
    const inEntry: LedgerPack = {
      name: "in",
      files: [{ path: "i.txt", sha256: B }],
    };
    const result = lib.nextLedger({
      ledger: {
        schemaVersion: 1,
        packs: [{ name: "out", files: [] }, inEntry],
      },
      plan: plan(
        [eOut, eIn],
        [
          { name: "out", outdated: true },
          { name: "in", outdated: false },
        ],
      ),
      ops: [op({ entry: eOut }), op({ entry: eIn })],
      rule: "outdated-only",
      diskHash: disk({ "o.txt": C, "i.txt": C }),
      manifestSha256: noManifest,
      now,
    });
    expect(result?.packs?.[0]?.files).toEqual([{ path: "o.txt", sha256: C }]);
    expect(result?.packs?.[1]).toBe(inEntry);
  });

  it("outdated-and-written also re-records a non-outdated pack with the written file's disk hash, keeping its other files and wiring", () => {
    const e = entry({ path: "q/a", source: "pack:q" });
    const wiring = { applied: ["hook"], skipped: ["script"] };
    const result = lib.nextLedger({
      ledger: {
        schemaVersion: 1,
        packs: [
          {
            name: "q",
            cliVersion: "1.8.0",
            via: "add-pack",
            files: [
              { path: "q/a", sha256: A },
              { path: "q/keep", sha256: B },
            ],
            wiring,
            dropped: [],
          },
        ],
      },
      plan: plan([e], [{ name: "q", outdated: false }]),
      ops: [op({ entry: e })],
      rule: "outdated-and-written",
      diskHash: disk({ "q/a": D }),
      manifestSha256: noManifest,
      now,
    });
    const pack = result?.packs?.[0];
    expect(pack?.files).toEqual([
      { path: "q/a", sha256: D },
      { path: "q/keep", sha256: B },
    ]);
    expect(pack?.wiring).toEqual(wiring);
    expect(pack?.via).toBe("update");
    expect(pack?.cliVersion).toBe("1.9.0");
    expect(pack?.installedAt).toBe(now);
  });

  it("outdated-and-written drops a deleted file and moves a renamed one in a non-outdated pack", () => {
    const del = entry({
      path: "q/gone",
      source: "pack:q",
      action: "delete",
      theirsSha256: null,
    });
    const ren = entry({
      path: "q/old",
      source: "pack:q",
      action: "rename",
      renamedTo: "q/new",
    });
    const result = lib.nextLedger({
      ledger: {
        packs: [
          {
            name: "q",
            files: [
              { path: "q/gone", sha256: A },
              { path: "q/old", sha256: A },
              { path: "q/keep", sha256: B },
            ],
          },
        ],
      },
      plan: plan([del, ren], [{ name: "q", outdated: false }]),
      ops: [
        op({ entry: del, kind: "delete", from: undefined }),
        op({ entry: ren, kind: "rename", target: "q/new" }),
      ],
      rule: "outdated-and-written",
      diskHash: disk({ "q/new": C, "q/keep": B }),
      manifestSha256: noManifest,
      now,
    });
    expect(result?.packs?.[0]?.files).toEqual([
      { path: "q/keep", sha256: B },
      { path: "q/new", sha256: C },
    ]);
  });

  it("outdated-and-written invents no entry for a written pack that is neither outdated nor in the ledger", () => {
    const e = entry({ path: "z/a", source: "pack:z" });
    const ledger: Ledger = { schemaVersion: 1, packs: [{ name: "other" }] };
    const result = lib.nextLedger({
      ledger,
      plan: plan([e], [{ name: "z", outdated: false }]),
      ops: [op({ entry: e })],
      rule: "outdated-and-written",
      diskHash: disk({ "z/a": D }),
      manifestSha256: noManifest,
      now,
    });
    expect(result?.packs?.map((p) => p.name)).toEqual(["other"]);
  });

  it("outdated-and-written still adds an entry for an outdated pack absent from the ledger", () => {
    const e = entry({ path: "z/a", source: "pack:z", theirsSha256: D });
    const result = lib.nextLedger({
      ledger: { schemaVersion: 1, packs: [{ name: "other" }] },
      plan: plan([e], [{ name: "z", outdated: true }]),
      ops: [op({ entry: e })],
      rule: "outdated-and-written",
      diskHash: disk({ "z/a": D }),
      manifestSha256: noManifest,
      now,
    });
    expect(result?.packs?.map((p) => p.name)).toEqual(["other", "z"]);
    expect(result?.packs?.[1]).toMatchObject({
      via: "update",
      files: [{ path: "z/a", sha256: D }],
    });
  });

  describe("an outdated pack", () => {
    const files = [
      entry({ path: "p/applied", source: "pack:p", theirsSha256: C }),
      entry({
        path: "p/kept",
        source: "pack:p",
        action: "keep",
        theirsSha256: C,
      }),
      entry({
        path: "p/current",
        source: "pack:p",
        action: "current",
        theirsSha256: C,
      }),
      entry({
        path: "p/absent",
        source: "pack:p",
        action: "add",
        theirsSha256: C,
      }),
      entry({
        path: "p/deleted",
        source: "pack:p",
        action: "delete",
        theirsSha256: null,
      }),
      entry({
        path: "p/merged",
        source: "pack:p",
        action: "merge",
        theirsSha256: C,
        staged: { theirs: "t", merged: "m" },
      }),
      entry({ path: "core.txt", source: "core" }),
    ];
    const ops = lib.planApply(plan(files), "theirs").ops;
    const appliedOps = ops.filter(
      (o) => o.entry.path !== "p/absent" && o.entry.path !== "core.txt",
    );

    it("gets files from its plan entries with the right hashes", () => {
      const result = lib.nextLedger({
        ledger: {
          schemaVersion: 1,
          packs: [
            {
              name: "p",
              manifestSha256: A,
              files: [{ path: "stale", sha256: A }],
              wiring: { applied: ["w"], skipped: [] },
            },
          ],
        },
        plan: plan(files, [{ name: "p", outdated: true }]),
        ops: appliedOps,
        rule: "outdated-only",
        diskHash: disk({
          "p/applied": C,
          "p/kept": B,
          "p/current": C,
          "p/merged": D,
          "core.txt": C,
        }),
        manifestSha256: noManifest,
        now,
      });
      expect(result?.packs?.[0]?.files).toEqual([
        { path: "p/applied", sha256: C },
        { path: "p/kept", sha256: null },
        { path: "p/current", sha256: C },
        { path: "p/merged", sha256: D },
      ]);
      expect(result?.packs?.[0]?.wiring).toEqual({
        applied: ["w"],
        skipped: [],
      });
    });

    it("sets via update and the plan's cliVersion, and takes manifestSha256 from the callback", () => {
      const result = lib.nextLedger({
        ledger: { schemaVersion: 1, packs: [{ name: "p", manifestSha256: A }] },
        plan: plan(files, [{ name: "p", outdated: true }]),
        ops: [],
        rule: "outdated-only",
        diskHash: disk({}),
        manifestSha256: (name) => (name === "p" ? B : undefined),
        now,
      });
      const pack = result?.packs?.[0];
      expect(pack?.via).toBe("update");
      expect(pack?.cliVersion).toBe("1.9.0");
      expect(pack?.manifestSha256).toBe(B);
    });

    it("keeps the previous manifestSha256 when the callback has none", () => {
      const result = lib.nextLedger({
        ledger: { schemaVersion: 1, packs: [{ name: "p", manifestSha256: A }] },
        plan: plan(files, [{ name: "p", outdated: true }]),
        ops: [],
        rule: "outdated-only",
        diskHash: disk({}),
        manifestSha256: noManifest,
        now,
      });
      expect(result?.packs?.[0]?.manifestSha256).toBe(A);
    });

    it("removes dropped entries whose file is now present, string or object", () => {
      const result = lib.nextLedger({
        ledger: {
          schemaVersion: 1,
          packs: [
            {
              name: "p",
              dropped: ["p/applied", { path: "p/current" }, "p/elsewhere"],
            },
          ],
        },
        plan: plan(files, [{ name: "p", outdated: true }]),
        ops: appliedOps,
        rule: "outdated-only",
        diskHash: disk({ "p/applied": C, "p/current": C }),
        manifestSha256: noManifest,
        now,
      });
      expect(result?.packs?.[0]?.dropped).toEqual(["p/elsewhere"]);
    });

    it("starts a schemaVersion 1 ledger when none exists", () => {
      const result = lib.nextLedger({
        ledger: undefined,
        plan: plan(files, [{ name: "p", outdated: true }]),
        ops: [],
        rule: "outdated-only",
        diskHash: disk({ "p/current": C }),
        manifestSha256: (): string => B,
        now,
      });
      expect(result?.schemaVersion).toBe(1);
      expect(result?.packs).toHaveLength(1);
      expect(result?.packs?.[0]).toMatchObject({
        name: "p",
        via: "update",
        manifestSha256: B,
        files: [{ path: "p/current", sha256: C }],
        wiring: { applied: [], skipped: [] },
      });
    });
  });

  it("returns the same ledger object when no pack is updated", () => {
    const ledger: Ledger = { schemaVersion: 1, packs: [{ name: "p" }] };
    const e = entry({ source: "core" });
    for (const rule of ["outdated-only", "outdated-and-written"]) {
      expect(
        lib.nextLedger({
          ledger,
          plan: plan([e], [{ name: "p", outdated: false }]),
          ops: [op({ entry: e })],
          rule,
          diskHash: disk({ "a.txt": C }),
          manifestSha256: noManifest,
          now,
        }),
      ).toBe(ledger);
    }
  });
});

describe("checkAppliedRecords", () => {
  const written = entry();
  const lockOk: Lock = {
    files: [
      { path: "a.txt", source: "core", baseSha256: C, status: "installed" },
    ],
  };

  function run(over: {
    lock?: Lock;
    ledger?: Ledger;
    ops?: Op[];
    tree?: Record<string, string>;
  }): Finding[] {
    return lib.checkAppliedRecords({
      repo,
      command,
      lock: over.lock ?? lockOk,
      ledger: over.ledger,
      ops: over.ops ?? [op({ entry: written })],
      tree: over.tree ?? { "a.txt": C },
    });
  }

  it("passes a written file recorded installed with the matching hash", () => {
    expect(run({})).toEqual([]);
  });

  it("accepts the tree as a Map", () => {
    expect(
      lib.checkAppliedRecords({
        repo,
        command,
        lock: lockOk,
        ops: [op({ entry: written })],
        tree: new Map([["a.txt", C]]),
      }),
    ).toEqual([]);
  });

  it.each([
    ["no record", { files: [] }],
    [
      "a not-installed record",
      { files: [{ path: "a.txt", baseSha256: C, status: "modified" }] },
    ],
  ])("flags %s as G6 high", (_name, lock) => {
    const out = run({ lock });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      property: "G6",
      severity: "high",
      repo,
      command,
    });
    expect(out[0]?.message).toContain("a.txt");
    expect(out[0]?.message).toContain("installed");
  });

  it("flags a hash mismatch as G6 high", () => {
    const out = run({ tree: { "a.txt": D } });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G6", severity: "high" });
    expect(out[0]?.message).toContain("hash");
  });

  it("skips the hash compare for a merged write", () => {
    const merged = entry({ action: "merge" });
    expect(
      run({
        ops: [op({ entry: merged, merged: true })],
        tree: { "a.txt": D },
      }),
    ).toEqual([]);
  });

  it("flags a merged write that is not recorded installed", () => {
    const merged = entry({ action: "merge" });
    const out = run({
      lock: { files: [] },
      ops: [op({ entry: merged, merged: true })],
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.property).toBe("G6");
  });

  it("flags a deleted path the lock still records installed", () => {
    const e = entry({ action: "delete", theirsSha256: null });
    const out = run({
      ops: [op({ entry: e, kind: "delete", from: undefined })],
      tree: {},
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G6", severity: "high" });
    expect(out[0]?.message).toContain("still records a.txt");
  });

  it("passes a deleted path the lock no longer records", () => {
    const e = entry({ action: "delete", theirsSha256: null });
    expect(
      run({
        lock: { files: [] },
        ops: [op({ entry: e, kind: "delete", from: undefined })],
        tree: {},
      }),
    ).toEqual([]);
  });

  it("flags a ledger stale hash for a written file", () => {
    const out = run({
      ledger: {
        packs: [{ name: "p", files: [{ path: "a.txt", sha256: B }] }],
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G6", severity: "high" });
    expect(out[0]?.message).toContain("stale hash");
  });

  it("accepts a ledger hash equal to the disk, and a null ledger hash", () => {
    expect(
      run({
        ledger: {
          packs: [
            { name: "p", files: [{ path: "a.txt", sha256: C }] },
            { name: "q", files: [{ path: "a.txt", sha256: null }] },
          ],
        },
      }),
    ).toEqual([]);
  });

  it("flags a ledger that lists a deleted file", () => {
    const e = entry({ action: "delete", theirsSha256: null });
    const out = run({
      lock: { files: [] },
      ops: [op({ entry: e, kind: "delete", from: undefined })],
      tree: {},
      ledger: {
        packs: [{ name: "p", files: [{ path: "a.txt", sha256: A }] }],
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G6", severity: "high" });
    expect(out[0]?.message).toContain("ledger still lists");
  });

  it("treats a rename's source as deleted and its target as written", () => {
    const e = entry({
      path: "old.txt",
      action: "rename",
      renamedTo: "new.txt",
    });
    const out = lib.checkAppliedRecords({
      repo,
      command,
      lock: {
        files: [
          { path: "old.txt", baseSha256: A, status: "installed" },
          { path: "new.txt", baseSha256: C, status: "installed" },
        ],
      },
      ops: [op({ entry: e, kind: "rename", target: "new.txt" })],
      tree: { "new.txt": C },
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("old.txt");
  });
});

describe("checkRecheck", () => {
  function recheck(planned: PlanFile[], ops: Op[]): Finding[] {
    return lib.checkRecheck({ repo, command, plan: plan(planned), ops });
  }

  it("accepts keep for a merged write (the file holds the owner's changes)", () => {
    expect(
      recheck(
        [entry({ action: "keep", reason: "local changes" })],
        [op({ entry: entry({ action: "merge" }), merged: true })],
      ),
    ).toEqual([]);
  });

  it.each(["review", "take"])(
    "still flags a merged write planned %s",
    (action) => {
      const out = recheck(
        [entry({ action, reason: "again" })],
        [op({ entry: entry({ action: "merge" }), merged: true })],
      );
      expect(out).toHaveLength(1);
      expect(out[0]?.property).toBe("G6");
      expect(out[0]?.message).toContain(action);
    },
  );

  it("still flags a non-merged write planned keep", () => {
    const out = recheck(
      [entry({ action: "keep", reason: "local changes" })],
      [op({ entry: entry(), merged: false })],
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("keep");
  });

  it("passes a written target planned current", () => {
    const e = entry();
    expect(
      recheck(
        [entry({ action: "current", reason: "same" })],
        [op({ entry: e })],
      ),
    ).toEqual([]);
  });

  it("passes a written target absent from the new plan", () => {
    expect(recheck([], [op({ entry: entry() })])).toEqual([]);
  });

  it.each(["take", "merge", "review", "conflict", "keep", "add"])(
    "flags a written target planned %s as G6 naming action and reason",
    (action) => {
      const out = recheck(
        [entry({ action, reason: "owner copy differs" })],
        [op({ entry: entry() })],
      );
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({
        property: "G6",
        severity: "high",
        repo,
        command,
      });
      expect(out[0]?.message).toContain("a.txt");
      expect(out[0]?.message).toContain(action);
      expect(out[0]?.message).toContain("owner copy differs");
    },
  );

  it("checks a rename at its target path", () => {
    const e = entry({
      path: "old.txt",
      action: "rename",
      renamedTo: "new.txt",
    });
    const out = recheck(
      [entry({ path: "new.txt", action: "take", reason: "again" })],
      [op({ entry: e, kind: "rename", target: "new.txt" })],
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("new.txt");
  });

  const del = entry({ action: "delete", theirsSha256: null });
  const delOp = (): Op => op({ entry: del, kind: "delete", from: undefined });

  it.each(["add", "take"])(
    "flags a deleted path that comes back planned %s",
    (action) => {
      const out = recheck([entry({ action, reason: "back again" })], [delOp()]);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ property: "G6", severity: "high" });
      expect(out[0]?.message).toBe(
        `after the update removed a.txt, it is planned ${action} again ("back again")`,
      );
    },
  );

  it.each(["keep", "current"])(
    "does not flag a deleted path planned %s",
    (action) => {
      expect(recheck([entry({ action, reason: "x" })], [delOp()])).toEqual([]);
    },
  );

  it("does not flag a deleted path absent from the new plan", () => {
    expect(recheck([], [delOp()])).toEqual([]);
  });

  it.each(["add", "take"])(
    "flags a rename's old path that comes back planned %s",
    (action) => {
      const e = entry({
        path: "old.txt",
        action: "rename",
        renamedTo: "new.txt",
      });
      const out = recheck(
        [entry({ path: "old.txt", action, reason: "back" })],
        [op({ entry: e, kind: "rename", target: "new.txt" })],
      );
      expect(out).toHaveLength(1);
      expect(out[0]?.message).toContain("after the update removed old.txt");
      expect(out[0]?.message).toContain(action);
    },
  );

  it("flags both a rename's old path coming back and its target not current", () => {
    const e = entry({
      path: "old.txt",
      action: "rename",
      renamedTo: "new.txt",
    });
    const out = recheck(
      [
        entry({ path: "old.txt", action: "add", reason: "back" }),
        entry({ path: "new.txt", action: "take", reason: "again" }),
      ],
      [op({ entry: e, kind: "rename", target: "new.txt" })],
    );
    expect(out).toHaveLength(2);
    expect(out[0]?.message).toContain("old.txt");
    expect(out[1]?.message).toContain("new.txt is planned take");
  });
});
