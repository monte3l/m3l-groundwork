// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const binDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "bin",
);

interface Finding {
  property: string;
  severity: string;
  repo: string;
  command: string;
  message: string;
}

type Tree = Map<string, string> | Record<string, string>;

interface PlanFile {
  path: string;
  action: string;
  renamedTo?: string;
  reason?: string;
  oursSha256?: string | null;
  theirsSha256?: string | null;
}

interface LockRecord {
  path: string;
  status: string;
}

interface LedgerPack {
  name?: string;
  files?: { path: string; sha256: string | null }[];
  dropped?: (string | { path: string })[];
}

interface History {
  versions: Record<
    string,
    {
      core?: Record<string, string>;
      packs?: Record<string, { files?: Record<string, string> }>;
    }
  >;
}

interface ReplayLib {
  SEVERITY: Record<string, string>;
  isNewerVersion(a: string, b: string): boolean;
  diffTrees(before: Tree, after: Tree): string[];
  isAllowedWrite(path: string, allowed: string[]): boolean;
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
    ledger: { packs?: LedgerPack[] };
    tree: Tree;
    packs: string[];
  }): Finding[];
  checkLockTruth(run: {
    repo: string;
    command: string;
    lockNext: { files?: LockRecord[] };
    plan: { files?: PlanFile[] };
    tree: Tree;
  }): Finding[];
  historyHashes(history: History): Map<string, Map<string, string>>;
  checkSilentKeeps(run: {
    repo: string;
    command: string;
    plan: { files?: PlanFile[] };
    history: History;
    lock?: { files?: LockRecord[] };
    ledger?: { packs?: LedgerPack[] };
  }): Finding[];
  normalize(value: unknown, opts?: { dropVersion?: boolean }): unknown;
  checkIdempotence(run: {
    repo: string;
    command: string;
    first: unknown;
    second: unknown;
  }): Finding[];
  planLines(doc: { files?: PlanFile[] } | undefined): Map<string, string>;
  diffAgainstBaseline(run: {
    repo: string;
    command: string;
    candidate: { files?: PlanFile[] } | undefined;
    baseline: { files?: PlanFile[] } | undefined;
  }): Finding[];
  summarize(findings: Finding[]): {
    failed: boolean;
    counts: Record<string, number>;
  };
  applyKnown(
    findings: (Finding & { tracker?: string })[],
    doc: unknown,
    today: string,
  ): {
    findings: (Finding & { tracker?: string })[];
    problems: string[];
    unused: string[];
  };
  renderReport(run: {
    candidate: string;
    baseline?: string;
    repos: string[];
    skipped?: string[];
    notes?: string[];
    findings: Finding[];
  }): string;
}

const lib = (await import(
  pathToFileURL(join(binDir, "lib", "replay.mjs")).href
)) as ReplayLib;

const repo = "r";
const command = "--update";
const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

function mk(property: string, severity: string, message = "m"): Finding {
  return { property, severity, repo, command, message };
}

describe("SEVERITY", () => {
  it("maps each property to its severity", () => {
    expect(lib.SEVERITY).toEqual({
      G1: "critical",
      G2: "blocking",
      G3: "blocking",
      G4: "high",
      G5: "high",
      G6: "high",
      G7: "other",
      G8: "info",
    });
  });
});

describe("isNewerVersion", () => {
  it.each([
    ["1.8.0", "1.7.0", true],
    ["1.7.0", "1.8.0", false],
    ["1.10.0", "1.9.9", true],
    ["1.9.9", "1.10.0", false],
    ["1.8.0", "1.8.0", false],
    ["1.8.1-rc.1", "1.8.0", true],
    ["1.8.0-rc.1", "1.8.0", false],
    ["2.0.0", "1.99.99", true],
  ])("isNewerVersion(%s, %s) is %s", (a, b, expected) => {
    expect(lib.isNewerVersion(a, b)).toBe(expected);
  });
});

describe("diffTrees", () => {
  it("reports added, removed and changed paths, sorted", () => {
    expect(
      lib.diffTrees(
        { keep: "1", gone: "2", edit: "3" },
        { keep: "1", edit: "4", new: "5" },
      ),
    ).toEqual(["edit", "gone", "new"]);
  });

  it("works on Maps and mixed inputs", () => {
    expect(lib.diffTrees(new Map([["a", "1"]]), new Map([["a", "2"]]))).toEqual(
      ["a"],
    );
    expect(lib.diffTrees(new Map([["a", "1"]]), { a: "1", b: "2" })).toEqual([
      "b",
    ]);
  });

  it("reports nothing for identical trees", () => {
    expect(lib.diffTrees({ a: "1" }, { a: "1" })).toEqual([]);
  });
});

describe("isAllowedWrite", () => {
  const allowed = [".groundwork/", "package.json"];

  it("accepts a path under a directory prefix", () => {
    expect(lib.isAllowedWrite(".groundwork/update/plan.json", allowed)).toBe(
      true,
    );
  });

  it("accepts an exact allowed path", () => {
    expect(lib.isAllowedWrite("package.json", allowed)).toBe(true);
  });

  it("rejects a sibling that only shares the prefix text", () => {
    expect(lib.isAllowedWrite(".groundwork-evil/x", allowed)).toBe(false);
  });

  it("treats a non-slash entry as exact, not a prefix", () => {
    expect(lib.isAllowedWrite("package.json.bak", allowed)).toBe(false);
  });
});

describe("checkWriteScope", () => {
  const base = { repo, command, allowed: [".groundwork/", "exact.txt"] };

  it("passes for writes inside the contract", () => {
    expect(
      lib.checkWriteScope({
        ...base,
        before: {},
        after: { ".groundwork/x": "1", "exact.txt": "2" },
      }),
    ).toEqual([]);
  });

  it("flags .groundwork-evil as outside a .groundwork/ prefix", () => {
    const out = lib.checkWriteScope({
      ...base,
      before: {},
      after: { ".groundwork-evil/x": "1" },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G1", severity: "critical" });
    expect(out[0]?.message).toContain(".groundwork-evil/x");
  });

  it("flags an added, a removed and a changed file together in one finding", () => {
    const out = lib.checkWriteScope({
      ...base,
      before: new Map([
        ["removed.txt", "1"],
        ["changed.txt", "1"],
      ]),
      after: new Map([
        ["changed.txt", "2"],
        ["added.txt", "1"],
      ]),
    });
    expect(out).toHaveLength(1);
    const msg = out[0]?.message ?? "";
    expect(msg).toContain("added.txt");
    expect(msg).toContain("removed.txt");
    expect(msg).toContain("changed.txt");
  });

  it("truncates the message after 10 paths", () => {
    const after: Record<string, string> = {};
    for (let i = 0; i < 13; i++) after[`f${String(i).padStart(2, "0")}`] = "1";
    const msg =
      lib.checkWriteScope({ ...base, before: {}, after })[0]?.message ?? "";
    expect(msg).toContain("f09");
    expect(msg).not.toContain("f10");
    expect(msg).toContain("and 3 more");
  });

  it("does not add a 'more' note at exactly 10 paths", () => {
    const after: Record<string, string> = {};
    for (let i = 0; i < 10; i++) after[`f${i}`] = "1";
    const msg =
      lib.checkWriteScope({ ...base, before: {}, after })[0]?.message ?? "";
    expect(msg).not.toContain("more");
  });
});

describe("checkOutcome", () => {
  const ok = { repo, command, stderr: "", expected: [0, 3], mustAccept: false };

  it("passes when the exit code is expected", () => {
    expect(lib.checkOutcome({ ...ok, exitCode: 0 })).toEqual([]);
    expect(lib.checkOutcome({ ...ok, exitCode: 3 })).toEqual([]);
  });

  it("reports exit 1 without a stack frame as a failure with the first stderr line", () => {
    const out = lib.checkOutcome({
      ...ok,
      exitCode: 1,
      stderr: "boom\nsecond",
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G2", severity: "blocking" });
    expect(out[0]?.message).toContain("failed (exit 1): boom");
    expect(out[0]?.message).not.toContain("crashed");
    expect(out[0]?.message).not.toContain("second");
  });

  it("reports exit 1 with a stack frame as a crash", () => {
    const out = lib.checkOutcome({
      ...ok,
      exitCode: 1,
      stderr: "Error: x\n    at run (/a/b.js:10:5)",
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("crashed (exit 1)");
  });

  it("treats a stack frame as a crash even with exit 0", () => {
    const out = lib.checkOutcome({
      ...ok,
      exitCode: 0,
      stderr: "Error: x\n    at run (/a/b.js:10:5)",
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("crashed (exit 0)");
  });

  it("treats a null exit code (signal) as a crash", () => {
    const out = lib.checkOutcome({ ...ok, exitCode: null });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("crashed (exit signal)");
  });

  it("accepts exit 2 when the command need not accept the project", () => {
    expect(lib.checkOutcome({ ...ok, exitCode: 2 })).toEqual([]);
  });

  it("reports exit 2 as a refusal when the command must accept", () => {
    const out = lib.checkOutcome({
      ...ok,
      exitCode: 2,
      mustAccept: true,
      stderr: "not updatable",
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G2", severity: "blocking" });
    expect(out[0]?.message).toContain("refused");
    expect(out[0]?.message).toContain("not updatable");
  });

  it("reports an unexpected non-crash, non-2 code as a refusal", () => {
    const out = lib.checkOutcome({ ...ok, exitCode: 4 });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("refused");
  });
});

describe("checkClassification", () => {
  it("passes when every command agrees", () => {
    expect(
      lib.checkClassification({
        repo,
        origins: { a: "adopted", b: "adopted" },
      }),
    ).toEqual([]);
  });

  it("ignores commands that reported no origin", () => {
    expect(
      lib.checkClassification({
        repo,
        origins: { a: "adopted", b: undefined },
      }),
    ).toEqual([]);
  });

  it("yields one G2 finding naming each command on disagreement", () => {
    const out = lib.checkClassification({
      repo,
      origins: { "--list-packs": "adopted", "--check-update": "unknown" },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G2", severity: "blocking" });
    expect(out[0]?.message).toContain("--list-packs says adopted");
    expect(out[0]?.message).toContain("--check-update says unknown");
  });
});

describe("checkLedgerTruth", () => {
  const run = (ledger: { packs?: LedgerPack[] }, tree: Tree, packs = ["p"]) =>
    lib.checkLedgerTruth({ repo, command, ledger, tree, packs });

  it("passes when recorded hashes match the disk", () => {
    expect(
      run(
        { packs: [{ name: "p", files: [{ path: "f", sha256: A }] }] },
        { f: A },
      ),
    ).toEqual([]);
  });

  it("checks only packs named in `packs`", () => {
    expect(
      run(
        {
          packs: [
            { name: "p", files: [{ path: "f", sha256: A }] },
            { name: "other", files: [{ path: "g", sha256: B }] },
          ],
        },
        { f: A },
      ),
    ).toEqual([]);
  });

  it("skips a null-hash entry", () => {
    expect(
      run({ packs: [{ name: "p", files: [{ path: "f", sha256: null }] }] }, {}),
    ).toEqual([]);
  });

  it("flags a hash mismatch as G4 high", () => {
    const out = run(
      { packs: [{ name: "p", files: [{ path: "f", sha256: A }] }] },
      { f: B },
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G4", severity: "high" });
    expect(out[0]?.message).toContain("does not match");
  });

  it("flags a missing file as G4 high", () => {
    const out = run(
      { packs: [{ name: "p", files: [{ path: "f", sha256: A }] }] },
      {},
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G4", severity: "high" });
    expect(out[0]?.message).toContain("not on disk");
  });

  it.each<[string, string | { path: string }]>([
    ["string", "gone"],
    ["object", { path: "gone" }],
  ])("flags a dropped path (%s form) still on disk", (_label, dropped) => {
    const out = run(
      {
        packs: [
          {
            name: "p",
            files: [{ path: "f", sha256: A }],
            dropped: [dropped],
          },
        ],
      },
      { f: A, gone: A },
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G4" });
    expect(out[0]?.message).toContain("dropped");
  });

  it("passes a dropped path that is absent from disk", () => {
    expect(
      run(
        {
          packs: [
            {
              name: "p",
              files: [{ path: "f", sha256: A }],
              dropped: ["gone"],
            },
          ],
        },
        { f: A },
      ),
    ).toEqual([]);
  });

  it("flags a registered pack the ledger does not list", () => {
    const out = run(
      { packs: [{ name: "other", files: [{ path: "f", sha256: A }] }] },
      { f: A },
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G4", severity: "high" });
    expect(out[0]?.message).toContain(
      "p was registered, but the ledger does not list it",
    );
  });

  it("flags a registered pack that lists no file", () => {
    const out = run({ packs: [{ name: "p", files: [] }] }, {});
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G4", severity: "high" });
    expect(out[0]?.message).toContain(
      "p was registered, but the ledger lists no file for it",
    );
  });

  it.each<[string, { packs?: LedgerPack[] }]>([
    ["empty", {}],
    ["empty packs array", { packs: [] }],
  ])("flags a registered pack against a %s ledger", (_label, ledger) => {
    const out = run(ledger, {});
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("does not list it");
  });

  it("makes no finding when no packs are registered", () => {
    expect(run({}, {}, [])).toEqual([]);
  });
});

describe("checkLockTruth", () => {
  const run = (
    files: LockRecord[],
    plan: PlanFile[],
    tree: Tree = {},
  ): Finding[] =>
    lib.checkLockTruth({
      repo,
      command,
      lockNext: { files },
      plan: { files: plan },
      tree,
    });

  it.each(["keep", "skip", "current"])(
    "flags an installed absent file whose plan action is %s",
    (action) => {
      const out = run(
        [{ path: "f", status: "installed" }],
        [{ path: "f", action }],
      );
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ property: "G4", severity: "high" });
      expect(out[0]?.message).toContain(`plans ${action}`);
    },
  );

  it("flags an installed absent file the plan does not list", () => {
    const out = run([{ path: "f", status: "installed" }], []);
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("does not plan it");
  });

  it.each(["take", "review", "add"])(
    "passes an installed absent file whose plan action is %s",
    (action) => {
      expect(
        run([{ path: "f", status: "installed" }], [{ path: "f", action }]),
      ).toEqual([]);
    },
  );

  it("passes an installed absent file that is the target of a planned rename", () => {
    expect(
      run(
        [{ path: "new/f", status: "installed" }],
        [{ path: "old/f", action: "rename", renamedTo: "new/f" }],
      ),
    ).toEqual([]);
  });

  it("still flags an unrelated absent file beside a planned rename", () => {
    const out = run(
      [{ path: "other", status: "installed" }],
      [{ path: "old/f", action: "rename", renamedTo: "new/f" }],
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("does not plan it");
  });

  it("still flags a rename target whose own plan entry is keep", () => {
    const out = run(
      [{ path: "new/f", status: "installed" }],
      [
        { path: "old/f", action: "rename", renamedTo: "new/f" },
        { path: "new/f", action: "keep" },
      ],
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("plans keep");
  });

  it("passes when the file is on disk", () => {
    expect(run([{ path: "f", status: "installed" }], [], { f: A })).toEqual([]);
  });

  it("ignores non-installed statuses", () => {
    expect(run([{ path: "f", status: "kept" }], [])).toEqual([]);
  });
});

describe("historyHashes", () => {
  const history: History = {
    versions: {
      "1.5.0": {
        core: { "a.md": A },
        packs: { p: { files: { "b.md": B } } },
      },
      "1.6.0": {
        core: { "a.md": A },
        packs: { p: { files: { "b.md": C } } },
      },
    },
  };

  it("maps path -> sha -> first version, from core and packs", () => {
    const map = lib.historyHashes(history);
    expect(map.get("a.md")?.get(A)).toBe("1.5.0");
    expect(map.get("b.md")?.get(B)).toBe("1.5.0");
    expect(map.get("b.md")?.get(C)).toBe("1.6.0");
  });

  it("walks releases oldest first by version, not by key order", () => {
    const map = lib.historyHashes({
      versions: {
        "1.10.0": { core: { "a.md": A } },
        "1.2.0": { core: { "a.md": A } },
      },
    });
    expect(map.get("a.md")?.get(A)).toBe("1.2.0");
  });

  it("tolerates a missing or empty history", () => {
    expect(lib.historyHashes({ versions: {} }).size).toBe(0);
    expect(lib.historyHashes({} as History).size).toBe(0);
  });
});

describe("checkSilentKeeps", () => {
  const history: History = {
    versions: {
      "1.6.0": { packs: { p: { files: { "f.md": A } } } },
      "1.7.0": { core: { "c.md": A } },
    },
  };
  const keep = (over: Partial<PlanFile> = {}): PlanFile => ({
    path: "f.md",
    action: "keep",
    reason: "changed only locally; upstream is unchanged",
    oursSha256: A,
    theirsSha256: B,
    ...over,
  });
  const run = (
    plan: PlanFile[],
    extra: {
      lock?: { files?: LockRecord[] };
      ledger?: { packs?: LedgerPack[] };
    } = {},
  ) =>
    lib.checkSilentKeeps({
      repo,
      command,
      plan: { files: plan },
      history,
      ...extra,
    });

  it("flags the M3L-270 shape as G5 high naming the release", () => {
    const out = run([keep()]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G5", severity: "high" });
    expect(out[0]?.message).toContain("release 1.6.0");
    expect(out[0]?.message).toContain("f.md");
    expect(out[0]?.message).toContain("keep");
  });

  it("flags a skip too", () => {
    expect(run([keep({ action: "skip" })])).toHaveLength(1);
  });

  it("counts core hashes as well as pack hashes", () => {
    const out = run([keep({ path: "c.md" })]);
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("release 1.7.0");
  });

  it("does not flag when ours equals theirs", () => {
    expect(run([keep({ theirsSha256: A })])).toEqual([]);
  });

  it("does not flag a tailored file (ours is no shipped hash)", () => {
    expect(run([keep({ oursSha256: C })])).toEqual([]);
  });

  it("does not flag when ours is null", () => {
    expect(run([keep({ oursSha256: null })])).toEqual([]);
  });

  it("does not flag when theirs is null", () => {
    expect(run([keep({ theirsSha256: null })])).toEqual([]);
  });

  it.each(["take", "review"])("does not flag action %s", (action) => {
    expect(run([keep({ action })])).toEqual([]);
  });

  it.each(["kept", "declined", "removed"])(
    "does not flag when the lock records %s",
    (status) => {
      expect(
        run([keep()], { lock: { files: [{ path: "f.md", status }] } }),
      ).toEqual([]);
    },
  );

  it("still flags when the lock status is installed", () => {
    expect(
      run([keep()], {
        lock: { files: [{ path: "f.md", status: "installed" }] },
      }),
    ).toHaveLength(1);
  });

  it("does not flag when the ledger records the file with a null hash", () => {
    expect(
      run([keep()], {
        ledger: {
          packs: [{ files: [{ path: "f.md", sha256: null }] }],
        },
      }),
    ).toEqual([]);
  });

  it("still flags when the ledger records a real hash", () => {
    expect(
      run([keep()], {
        ledger: { packs: [{ files: [{ path: "f.md", sha256: A }] }] },
      }),
    ).toHaveLength(1);
  });
});

describe("normalize", () => {
  it("drops run-specific keys at any depth", () => {
    expect(
      lib.normalize({
        generatedAt: "t",
        targetDir: "/x",
        a: { installedAt: "t", updatedAt: "t", keep: 1 },
        list: [{ generatedAt: "t", v: 2 }],
      }),
    ).toEqual({ a: { keep: 1 }, list: [{ v: 2 }] });
  });

  it("keeps cliVersion unless dropVersion is set", () => {
    expect(lib.normalize({ cliVersion: "1", a: 1 })).toEqual({
      cliVersion: "1",
      a: 1,
    });
    expect(
      lib.normalize({ cliVersion: "1", a: 1 }, { dropVersion: true }),
    ).toEqual({ a: 1 });
  });

  it("passes primitives and null through", () => {
    expect(lib.normalize(null)).toBeNull();
    expect(lib.normalize(5)).toBe(5);
    expect(lib.normalize("s")).toBe("s");
  });
});

describe("checkIdempotence", () => {
  it("passes when only volatile fields and key order differ", () => {
    expect(
      lib.checkIdempotence({
        repo,
        command,
        first: { a: 1, b: 2, generatedAt: "t1", targetDir: "/x" },
        second: { b: 2, a: 1, generatedAt: "t2", targetDir: "/y" },
      }),
    ).toEqual([]);
  });

  it("reports a real difference as a G7 finding with severity other", () => {
    const out = lib.checkIdempotence({
      repo,
      command,
      first: { a: 1 },
      second: { a: 2 },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G7", severity: "other" });
  });
});

describe("planLines", () => {
  it("maps path to 'action (reason)'", () => {
    expect([
      ...lib.planLines({
        files: [
          { path: "a", action: "keep", reason: "why" },
          { path: "b", action: "take" },
        ],
      }),
    ]).toEqual([
      ["a", "keep (why)"],
      ["b", "take ()"],
    ]);
  });

  it("returns an empty map for an undefined doc", () => {
    expect(lib.planLines(undefined).size).toBe(0);
  });
});

describe("diffAgainstBaseline", () => {
  const doc = (action: string) => ({
    files: [{ path: "f", action, reason: "r" }],
  });

  it("gives nothing for identical plans", () => {
    expect(
      lib.diffAgainstBaseline({
        repo,
        command,
        candidate: doc("keep"),
        baseline: doc("keep"),
      }),
    ).toEqual([]);
  });

  it("gives one G8 info finding for a changed action", () => {
    const out = lib.diffAgainstBaseline({
      repo,
      command,
      candidate: doc("take"),
      baseline: doc("keep"),
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ property: "G8", severity: "info" });
    expect(out[0]?.message).toBe("f: keep (r) -> take (r)");
  });

  it("reports a path present on one side as absent on the other", () => {
    const out = lib.diffAgainstBaseline({
      repo,
      command,
      candidate: doc("take"),
      baseline: { files: [] },
    });
    expect(out[0]?.message).toBe("f: absent -> take (r)");
  });

  it("gives one finding when only one side is undefined", () => {
    const noBaseline = lib.diffAgainstBaseline({
      repo,
      command,
      candidate: doc("keep"),
      baseline: undefined,
    });
    expect(noBaseline).toHaveLength(1);
    expect(noBaseline[0]?.message).toContain("only the candidate");
    const noCandidate = lib.diffAgainstBaseline({
      repo,
      command,
      candidate: undefined,
      baseline: doc("keep"),
    });
    expect(noCandidate).toHaveLength(1);
    expect(noCandidate[0]?.message).toContain("only the baseline");
  });

  it("gives nothing when both are undefined", () => {
    expect(
      lib.diffAgainstBaseline({
        repo,
        command,
        candidate: undefined,
        baseline: undefined,
      }),
    ).toEqual([]);
  });
});

describe("summarize", () => {
  it.each(["critical", "blocking", "high"])("fails on a %s finding", (sev) => {
    expect(lib.summarize([mk("G1", sev)]).failed).toBe(true);
  });

  it("does not fail on only other and info findings", () => {
    expect(lib.summarize([mk("G7", "other"), mk("G8", "info")]).failed).toBe(
      false,
    );
  });

  it("counts by severity", () => {
    expect(
      lib.summarize([mk("G4", "high"), mk("G5", "high"), mk("G8", "info")]),
    ).toEqual({ failed: true, counts: { high: 2, info: 1 } });
  });

  it("is not failed for no findings", () => {
    expect(lib.summarize([])).toEqual({ failed: false, counts: {} });
  });
});

describe("renderReport", () => {
  const base = { candidate: "1.9.0", baseline: "1.8.2", repos: ["x", "y"] };

  it("prints PASS with 'no findings' when clean", () => {
    const out = lib.renderReport({ ...base, findings: [] });
    expect(out).toContain("**PASS**: no findings.");
    expect(out).toContain("Baseline: 1.8.2.");
    expect(out).toContain("Repositories: x, y.");
    expect(out).not.toContain("| Severity |");
    expect(out.endsWith("\n")).toBe(true);
  });

  it("prints FAIL and a tally when a failing finding exists", () => {
    const out = lib.renderReport({
      ...base,
      findings: [mk("G4", "high"), mk("G8", "info")],
    });
    expect(out).toContain("**FAIL**: 1 high, 1 info.");
  });

  it("prints PASS for info-only findings", () => {
    expect(
      lib.renderReport({ ...base, findings: [mk("G8", "info")] }),
    ).toContain("**PASS**");
  });

  it("says baseline none when absent", () => {
    expect(
      lib.renderReport({ candidate: "1", repos: ["x"], findings: [] }),
    ).toContain("Baseline: none.");
  });

  it("lists skipped reasons when given", () => {
    const out = lib.renderReport({
      ...base,
      skipped: ["no network", "repo gone"],
      findings: [],
    });
    expect(out).toContain("Skipped:");
    expect(out).toContain("- no network");
    expect(out).toContain("- repo gone");
  });

  it("renders each note on its own line after the summary and before Skipped", () => {
    const out = lib.renderReport({
      ...base,
      notes: ["note one", "note two"],
      skipped: ["gone"],
      findings: [],
    });
    const lines = out.split("\n");
    const summary = lines.findIndex((l) => l.startsWith("**PASS**"));
    expect(lines.slice(summary, summary + 6)).toEqual([
      lines[summary],
      "",
      "note one",
      "",
      "note two",
      "",
    ]);
    expect(lines[summary + 6]).toBe("Skipped:");
  });

  it("renders as before when there are no notes", () => {
    const plain = lib.renderReport({ ...base, findings: [] });
    expect(lib.renderReport({ ...base, notes: [], findings: [] })).toBe(plain);
    const lines = plain.split("\n");
    const summary = lines.findIndex((l) => l.startsWith("**PASS**"));
    expect(lines.slice(summary + 1)).toEqual(["", ""]);
  });

  it("omits the skipped block when none", () => {
    expect(lib.renderReport({ ...base, findings: [] })).not.toContain(
      "Skipped:",
    );
  });

  it("sorts rows most severe first", () => {
    const out = lib.renderReport({
      ...base,
      findings: [
        mk("G8", "info", "i"),
        mk("G4", "high", "h"),
        mk("G1", "critical", "c"),
        mk("G7", "other", "o"),
        mk("G2", "blocking", "b"),
      ],
    });
    const rows = out.split("\n").filter((l) => /^\| (?!Severity|---)/.test(l));
    expect(rows.map((r) => r.split(" | ")[0])).toEqual([
      "| critical",
      "| blocking",
      "| high",
      "| other",
      "| info",
    ]);
  });

  it("renders a tracked finding as known (tracker), after high and before other", () => {
    const out = lib.renderReport({
      ...base,
      findings: [
        mk("G7", "other", "o"),
        { ...mk("G2", "known", "k"), tracker: "M3L-278" } as Finding,
        mk("G4", "high", "h"),
      ],
    });
    const rows = out.split("\n").filter((l) => /^\| (?!Severity|---)/.test(l));
    expect(rows.map((r) => r.split(" | ")[0])).toEqual([
      "| high",
      "| known (M3L-278)",
      "| other",
    ]);
    expect(out).toContain("1 known");
  });

  it("passes a report whose only finding is known", () => {
    const out = lib.renderReport({
      ...base,
      findings: [{ ...mk("G2", "known"), tracker: "M3L-278" } as Finding],
    });
    expect(out).toContain("**PASS**: 1 known.");
  });

  it("escapes pipes in messages", () => {
    const out = lib.renderReport({
      ...base,
      findings: [mk("G4", "high", "a|b")],
    });
    expect(out).toContain("a\\|b");
  });
});

describe("applyKnown", () => {
  const today = "2026-12-11";
  const entry = {
    property: "G2",
    repo,
    command,
    tracker: "M3L-278",
    until: "2027-01-01",
  };
  const doc = (...known: unknown[]): unknown => ({ known });

  it("turns a matching blocking finding into known with its tracker and stops failing the run", () => {
    const input = [mk("G2", "blocking", "boom here")];
    expect(lib.summarize(input).failed).toBe(true);
    const out = lib.applyKnown(input, doc({ ...entry, match: "boom" }), today);
    expect(out.findings).toEqual([
      { ...mk("G2", "known", "boom here"), tracker: "M3L-278" },
    ]);
    expect(out.problems).toEqual([]);
    expect(out.unused).toEqual([]);
    expect(lib.summarize(out.findings).failed).toBe(false);
  });

  it("matches any message when match is omitted", () => {
    const out = lib.applyKnown(
      [mk("G2", "blocking", "anything")],
      doc(entry),
      today,
    );
    expect(out.findings[0]?.severity).toBe("known");
  });

  it.each([
    ["match", { ...entry, match: "nope" }],
    ["property", { ...entry, property: "G3" }],
    ["repo", { ...entry, repo: "other" }],
    ["command", { ...entry, command: "--check-update" }],
  ])("leaves the finding untouched when %s differs", (_name, e) => {
    const f = mk("G2", "blocking", "boom");
    const out = lib.applyKnown([f], doc(e), today);
    expect(out.findings).toEqual([f]);
    expect(out.findings[0]?.tracker).toBeUndefined();
    expect(out.unused).toHaveLength(1);
    expect(out.unused[0]).toContain("M3L-278");
  });

  it("still matches when until equals today", () => {
    const out = lib.applyKnown(
      [mk("G2", "blocking")],
      doc({ ...entry, until: today }),
      today,
    );
    expect(out.findings[0]?.severity).toBe("known");
  });

  it("does not match after until, and does not list the expired entry as unused", () => {
    const f = mk("G2", "blocking");
    const out = lib.applyKnown(
      [f],
      doc({ ...entry, until: "2026-12-10" }),
      today,
    );
    expect(out.findings).toEqual([f]);
    expect(out.unused).toEqual([]);
    expect(out.problems).toEqual([]);
  });

  it("lists a current entry that matched nothing as unused", () => {
    const out = lib.applyKnown([], doc(entry), today);
    expect(out.unused).toEqual([
      "known entry for G2 r --update (M3L-278) matched nothing",
    ]);
  });

  it.each([
    ["a missing field", { ...entry, tracker: undefined }, "tracker"],
    ["an empty string", { ...entry, repo: "" }, "repo"],
    ["a bad until format", { ...entry, until: "1/1/2027" }, "until"],
    ["a non-string match", { ...entry, match: 5 }, "match"],
    ["an empty match", { ...entry, match: "" }, "match (empty)"],
    ["an until with month 13", { ...entry, until: "2027-13-45" }, "until"],
    [
      "an until on a non-leap Feb 30",
      { ...entry, until: "2027-02-30" },
      "until",
    ],
    [
      "an until on a non-leap Feb 29",
      { ...entry, until: "2027-02-29" },
      "until",
    ],
  ])("reports %s as a problem", (_name, e, field) => {
    const out = lib.applyKnown([mk("G2", "blocking")], doc(e), today);
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]).toContain("known entry 0 is invalid");
    expect(out.problems[0]).toContain(field);
    expect(out.findings[0]?.severity).toBe("blocking");
    expect(out.unused).toEqual([]);
  });

  it("accepts a real leap day as until", () => {
    const out = lib.applyKnown(
      [mk("G2", "blocking")],
      doc({ ...entry, until: "2028-02-29" }),
      today,
    );
    expect(out.problems).toEqual([]);
    expect(out.findings[0]?.severity).toBe("known");
  });

  it("reports a doc without a known array, and none for an undefined doc", () => {
    expect(lib.applyKnown([], {}, today).problems).toHaveLength(1);
    expect(lib.applyKnown([], { known: "x" }, today).problems).toHaveLength(1);
    expect(lib.applyKnown([], undefined, today)).toEqual({
      findings: [],
      problems: [],
      unused: [],
    });
  });

  it("does not mutate the input findings or array", () => {
    const f = mk("G2", "blocking", "boom");
    const input = [f];
    const snapshot = structuredClone(input);
    const out = lib.applyKnown(input, doc(entry), today);
    expect(out.findings).not.toBe(input);
    expect(input).toEqual(snapshot);
    expect(f.severity).toBe("blocking");
    expect(Object.hasOwn(f, "tracker")).toBe(false);
  });
});
