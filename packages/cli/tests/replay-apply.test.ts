// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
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
  planApply(
    plan: Plan | undefined,
    policy: "defaults" | "theirs",
  ): { ops: Op[]; problems: string[] };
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
