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

interface History {
  versions: Record<
    string,
    { core: Record<string, string>; packs: Record<string, unknown> }
  >;
}

interface PlanFile {
  path: string;
  action: string;
  baseSha256: string | null;
  oursSha256: string | null;
  theirsSha256: string | null;
}

interface Op {
  entry: PlanFile;
  kind: string;
  target: string;
  merged: boolean;
}

interface Lock {
  baseVersion: string;
  files?: {
    path: string;
    source: string;
    baseSha256: string | null;
    status: string;
  }[];
}

interface Ledger {
  packs?: {
    name: string;
    files?: { path: string; sha256: string | null }[];
    dropped?: (string | { path: string })[];
  }[];
}

interface UntouchedFile {
  path: string;
  source: string;
  action: string;
  reason: string;
  baseSha256: string | null;
  oursSha256: string | null;
}

interface Invalid {
  invalid: string;
}

type Tree = Map<string, string> | Record<string, string>;

interface ReplayUpgradeLib {
  planReleases(input: {
    history: History;
    published: string[];
    candidateVersion: string;
    wanted: "all" | string[];
  }): { releases: string[]; skipped: string[]; unknown: string[] };
  asUpgradeFindings(findings: Finding[]): Finding[];
  missedChanges(input: { before: Tree; after: Tree }): string[];
  checkUntouchedPlan(input: {
    repo: string;
    command: string;
    plan:
      | {
          base: { lockSha256: string | null };
          files: UntouchedFile[];
        }
      | undefined;
    packs: string[];
  }): Finding[];
  checkUpgradeRecords(input: {
    repo: string;
    command: string;
    version: string;
    lock: Lock | Invalid;
    ledger?: Ledger | Invalid | undefined;
    previous?: { lock?: Lock | Invalid; ledger?: Ledger | Invalid } | undefined;
    plan: { files?: PlanFile[] };
    ops: Op[];
    tree: Tree;
  }): Finding[];
  checkPluginCopies(input: {
    repo: string;
    command: string;
    settings: { invalid?: string; hooks?: object } | undefined;
    before: Tree;
    tree: Tree;
    confirmed: boolean;
    lockless: boolean;
    packs: string[];
  }): Finding[];
}

const lib = (await import(
  pathToFileURL(join(binDir, "lib", "replay-upgrade.mjs")).href
)) as ReplayUpgradeLib;

const repo = "fresh@1.0.0";
const command = "upgrade";
const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const D = "d".repeat(64);

function release(core: Record<string, string> = {}): History["versions"][""] {
  return { core, packs: {} };
}

function historyOf(...versions: string[]): History {
  return {
    versions: Object.fromEntries(versions.map((v) => [v, release()])),
  };
}

describe("planReleases", () => {
  it("lists recorded, published releases oldest first by version", () => {
    const plan = lib.planReleases({
      history: historyOf("1.10.0", "1.2.0", "1.9.0"),
      published: ["1.9.0", "1.10.0", "1.2.0"],
      candidateVersion: "2.0.0",
      wanted: "all",
    });
    expect(plan).toEqual({
      releases: ["1.2.0", "1.9.0", "1.10.0"],
      skipped: [],
      unknown: [],
    });
  });

  it("includes the release equal to the candidate", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0", "1.1.0"),
      published: ["1.0.0", "1.1.0"],
      candidateVersion: "1.1.0",
      wanted: "all",
    });
    expect(plan.releases).toEqual(["1.0.0", "1.1.0"]);
  });

  it("skips an unpublished release with a message naming it and 'not on npm'", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0", "1.1.0"),
      published: ["1.0.0"],
      candidateVersion: "2.0.0",
      wanted: "all",
    });
    expect(plan.releases).toEqual(["1.0.0"]);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]).toContain("1.1.0");
    expect(plan.skipped[0]).toContain("not on npm");
  });

  it("skips a release newer than the candidate with a message naming it and 'newer than'", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0", "3.0.0"),
      published: ["1.0.0", "3.0.0"],
      candidateVersion: "2.0.0",
      wanted: "all",
    });
    expect(plan.releases).toEqual(["1.0.0"]);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]).toContain("3.0.0");
    expect(plan.skipped[0]).toContain("newer than");
  });

  it("keeps only the wanted versions", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0", "1.1.0", "1.2.0"),
      published: ["1.0.0", "1.1.0", "1.2.0"],
      candidateVersion: "2.0.0",
      wanted: ["1.2.0", "1.0.0"],
    });
    expect(plan).toEqual({
      releases: ["1.0.0", "1.2.0"],
      skipped: [],
      unknown: [],
    });
  });

  it("reports a wanted version the history does not record as unknown", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0"),
      published: ["1.0.0", "9.9.9"],
      candidateVersion: "10.0.0",
      wanted: ["1.0.0", "9.9.9"],
    });
    expect(plan.releases).toEqual(["1.0.0"]);
    expect(plan.unknown).toEqual(["9.9.9"]);
  });

  it("skips a wanted, unpublished release", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0", "1.1.0"),
      published: ["1.0.0"],
      candidateVersion: "2.0.0",
      wanted: ["1.1.0"],
    });
    expect(plan.releases).toEqual([]);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]).toContain("1.1.0");
    expect(plan.skipped[0]).toContain("not on npm");
  });

  it("skips a wanted release newer than the candidate", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0", "3.0.0"),
      published: ["1.0.0", "3.0.0"],
      candidateVersion: "2.0.0",
      wanted: ["3.0.0"],
    });
    expect(plan.releases).toEqual([]);
    expect(plan.skipped[0]).toContain("newer than");
  });

  it("reports nothing as skipped for a recorded release nobody wanted", () => {
    const plan = lib.planReleases({
      history: historyOf("1.0.0", "1.1.0"),
      published: ["1.0.0"],
      candidateVersion: "2.0.0",
      wanted: ["1.0.0"],
    });
    expect(plan.skipped).toEqual([]);
  });
});

describe("asUpgradeFindings", () => {
  function mk(property: string, severity: string): Finding {
    return { property, severity, repo, command, message: "refused it" };
  }

  it.each(["G2", "G4", "G5", "G6"])(
    "turns a %s finding into a blocking G3 with the original property prefixed",
    (property) => {
      const [out] = lib.asUpgradeFindings([mk(property, "high")]);
      expect(out).toEqual({
        property: "G3",
        severity: "blocking",
        repo,
        command,
        message: `${property}: refused it`,
      });
    },
  );

  it.each([
    ["G1", "critical"],
    ["G7", "other"],
    ["G8", "info"],
    ["G3", "blocking"],
  ])("returns a %s finding unchanged", (property, severity) => {
    const input = mk(property, severity);
    expect(lib.asUpgradeFindings([input])).toEqual([input]);
  });

  it("does not mutate its input and returns a new array", () => {
    const input = [mk("G2", "blocking"), mk("G1", "critical")];
    const snapshot = structuredClone(input);
    const out = lib.asUpgradeFindings(input);
    expect(out).not.toBe(input);
    expect(input).toEqual(snapshot);
  });

  it("keeps the order of a mixed list", () => {
    const out = lib.asUpgradeFindings([
      mk("G6", "high"),
      mk("G1", "critical"),
      mk("G4", "high"),
    ]);
    expect(out.map((f) => f.property)).toEqual(["G3", "G1", "G3"]);
  });
});

describe("missedChanges", () => {
  it("lists paths changed, added and removed, sorted", () => {
    const before = new Map([
      ["z.txt", A],
      ["a.txt", A],
      ["b.txt", B],
      ["gone.txt", C],
    ]);
    const after = new Map([
      ["z.txt", D],
      ["a.txt", D],
      ["b.txt", B],
      ["added.txt", C],
    ]);
    expect(lib.missedChanges({ before, after })).toEqual([
      "a.txt",
      "added.txt",
      "gone.txt",
      "z.txt",
    ]);
  });

  it.each([
    ["changed", { "a.txt": A }, { "a.txt": D }],
    ["added", {}, { "a.txt": D }],
    ["removed", { "a.txt": A }, {}],
  ])("lists a %s path", (_name, before, after) => {
    expect(lib.missedChanges({ before, after })).toEqual(["a.txt"]);
  });

  it("accepts plain objects and mixed Map and object", () => {
    expect(
      lib.missedChanges({ before: { "a.txt": A }, after: { "a.txt": D } }),
    ).toEqual(["a.txt"]);
    expect(
      lib.missedChanges({
        before: new Map([["a.txt", A]]),
        after: { "a.txt": D },
      }),
    ).toEqual(["a.txt"]);
  });

  it("lists nothing when both sides are the same", () => {
    expect(
      lib.missedChanges({
        before: { "a.txt": A, "b.txt": B },
        after: new Map([
          ["b.txt", B],
          ["a.txt", A],
        ]),
      }),
    ).toEqual([]);
  });

  it.each([
    ["changed", { "README.md": A }, { "README.md": D }],
    ["added", {}, { "README.md": D }],
    ["removed", { "README.md": A }, {}],
  ])("never lists README.md, even when %s", (_name, before, after) => {
    expect(lib.missedChanges({ before, after })).toEqual([]);
  });
});

describe("checkUpgradeRecords", () => {
  const VERSION = "2.0.0";

  function planFile(over: Partial<PlanFile> = {}): PlanFile {
    return {
      path: "a.txt",
      action: "take",
      baseSha256: A,
      oursSha256: A,
      theirsSha256: B,
      ...over,
    };
  }

  function op(over: Partial<Op> = {}): Op {
    const entry = over.entry ?? planFile();
    return { entry, kind: "write", target: entry.path, merged: false, ...over };
  }

  function run(
    over: Partial<Parameters<ReplayUpgradeLib["checkUpgradeRecords"]>[0]> = {},
  ): Finding[] {
    return lib.checkUpgradeRecords({
      repo,
      command,
      version: VERSION,
      lock: {
        baseVersion: VERSION,
        files: [
          { path: "a.txt", source: "core", baseSha256: B, status: "installed" },
        ],
      },
      plan: { files: [planFile()] },
      ops: [op()],
      tree: { "a.txt": B },
      ...over,
    });
  }

  it("is clean when lock, ledger and disk agree", () => {
    expect(
      run({
        ledger: {
          packs: [{ name: "p", files: [{ path: "p.txt", sha256: C }] }],
        },
        tree: { "a.txt": B, "p.txt": C },
      }),
    ).toEqual([]);
  });

  it("is clean with an undefined ledger and a lock without a file list", () => {
    expect(run({ lock: { baseVersion: VERSION }, ledger: undefined })).toEqual(
      [],
    );
  });

  it("reports a lock base that is not the candidate's version, naming both", () => {
    const out = run({
      lock: { baseVersion: "1.0.0", files: [] },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      property: "G3",
      severity: "blocking",
      repo,
      command,
    });
    expect(out[0]?.message).toContain("1.0.0");
    expect(out[0]?.message).toContain("2.0.0");
  });

  it("reports an installed record whose file is not on disk", () => {
    const out = run({ tree: new Map() });
    expect(out).toHaveLength(1);
    expect(out[0]?.property).toBe("G3");
    expect(out[0]?.message).toContain("a.txt");
    expect(out[0]?.message).toContain("not on disk");
  });

  it.each(["kept", "declined", "removed", "pending"])(
    "ignores a %s record whose file is absent or different",
    (status) => {
      const lock: Lock = {
        baseVersion: VERSION,
        files: [{ path: "a.txt", source: "core", baseSha256: A, status }],
      };
      expect(run({ lock, tree: {} })).toEqual([]);
      expect(run({ lock, tree: { "a.txt": D } })).toEqual([]);
    },
  );

  it("reports an installed record whose hash differs from the disk", () => {
    const out = run({ tree: { "a.txt": D } });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("a.txt");
    expect(out[0]?.message).toContain("does not match");
  });

  it("accepts a Map tree", () => {
    expect(run({ tree: new Map([["a.txt", D]]) })).toHaveLength(1);
  });

  it("does not compare a file an op merged, whatever the plan said", () => {
    const entry = planFile({ oursSha256: A });
    expect(
      run({
        plan: { files: [entry] },
        ops: [op({ entry, merged: true })],
        tree: { "a.txt": D },
      }),
    ).toEqual([]);
  });

  it("does not compare a file with local changes when no op targets it", () => {
    const entry = planFile({ action: "keep", oursSha256: C });
    expect(
      run({ plan: { files: [entry] }, ops: [], tree: { "a.txt": D } }),
    ).toEqual([]);
  });

  it("compares a file an unmerged op wrote even when the plan said ours differs from base", () => {
    const entry = planFile({ oursSha256: C });
    const out = run({
      plan: { files: [entry] },
      ops: [op({ entry, merged: false })],
      tree: { "a.txt": D },
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("does not match");
  });

  it("compares an untouched file no op targets (ours equals base)", () => {
    const entry = planFile({ action: "current", oursSha256: A });
    const out = run({
      plan: { files: [entry] },
      ops: [],
      tree: { "a.txt": D },
    });
    expect(out).toHaveLength(1);
  });

  it("compares a record with no plan entry and no op", () => {
    const out = run({ plan: { files: [] }, ops: [], tree: { "a.txt": D } });
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("does not match");
  });

  it("gives one finding per problem", () => {
    const out = run({
      lock: {
        baseVersion: "1.0.0",
        files: [
          { path: "a.txt", source: "core", baseSha256: B, status: "installed" },
          { path: "b.txt", source: "core", baseSha256: B, status: "installed" },
        ],
      },
      plan: { files: [] },
      ops: [],
      tree: { "a.txt": D },
    });
    expect(out).toHaveLength(3);
    expect(out.every((f) => f.property === "G3")).toBe(true);
  });

  describe("ledger pack files", () => {
    const ledger = (sha256: string | null): Ledger => ({
      packs: [{ name: "extras", files: [{ path: "p.txt", sha256 }] }],
    });
    const lockOnly: Lock = { baseVersion: VERSION, files: [] };

    it("reports a file not on disk, naming the pack and path", () => {
      const out = run({ lock: lockOnly, ledger: ledger(C), tree: {} });
      expect(out).toHaveLength(1);
      expect(out[0]?.message).toContain("extras");
      expect(out[0]?.message).toContain("p.txt");
      expect(out[0]?.message).toContain("not on disk");
    });

    it("reports a hash that does not match the disk, naming the pack", () => {
      const out = run({
        lock: lockOnly,
        ledger: ledger(C),
        tree: { "p.txt": D },
      });
      expect(out).toHaveLength(1);
      expect(out[0]?.message).toContain("extras");
      expect(out[0]?.message).toContain("does not match");
    });

    it("skips a null hash, which records the owner's own copy", () => {
      expect(run({ lock: lockOnly, ledger: ledger(null), tree: {} })).toEqual(
        [],
      );
    });

    it("applies the same local-change exemption as lock records", () => {
      const entry = planFile({ path: "p.txt", oursSha256: C });
      expect(
        run({
          lock: lockOnly,
          ledger: ledger(B),
          plan: { files: [entry] },
          ops: [op({ entry, merged: true })],
          tree: { "p.txt": D },
        }),
      ).toEqual([]);
    });

    it("tolerates a pack without a file list", () => {
      expect(
        run({
          lock: lockOnly,
          ledger: { packs: [{ name: "extras" }] },
          tree: {},
        }),
      ).toEqual([]);
    });
  });

  describe("records the apply lost (previous)", () => {
    const rec = (path: string, status = "installed") => ({
      path,
      source: "core",
      baseSha256: B,
      status,
    });
    const prevLock: Lock = {
      baseVersion: "1.0.0",
      files: [rec("a.txt"), rec("b.txt")],
    };
    const removal = (kind: "delete" | "rename"): Op => {
      const entry = planFile({ path: "b.txt", action: "remove" });
      return {
        entry,
        kind,
        target: kind === "delete" ? "b.txt" : "c.txt",
        merged: false,
      };
    };

    it("reports an installed record the new lock no longer holds", () => {
      const out = run({ previous: { lock: prevLock } });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ property: "G3", severity: "blocking" });
      expect(out[0]?.message).toContain("b.txt");
      expect(out[0]?.message).toContain("no longer records");
    });

    it.each(["delete", "rename"] as const)(
      "does not report a record a %s op removed",
      (kind) => {
        expect(
          run({
            previous: { lock: prevLock },
            ops: [op(), removal(kind)],
            plan: { files: [planFile()] },
          }),
        ).toEqual([]);
      },
    );

    it.each(["declined", "kept", "removed"])(
      "reports a record the new lock holds only as %s",
      (status) => {
        const out = run({
          lock: {
            baseVersion: VERSION,
            files: [rec("a.txt"), rec("b.txt", status)],
          },
          previous: { lock: prevLock },
          tree: { "a.txt": B },
        });
        expect(out).toHaveLength(1);
        expect(out[0]?.message).toContain("b.txt");
        expect(out[0]?.message).toContain("no longer records");
        expect(out[0]?.message).toContain("as installed");
      },
    );

    it("does not report a record still installed in the new lock", () => {
      expect(
        run({
          lock: {
            baseVersion: VERSION,
            files: [rec("a.txt"), rec("b.txt")],
          },
          previous: { lock: prevLock },
          tree: { "a.txt": B, "b.txt": B },
        }),
      ).toEqual([]);
    });

    it("ignores a previous record that was not installed", () => {
      expect(
        run({
          previous: {
            lock: {
              baseVersion: "1.0.0",
              files: [rec("a.txt"), rec("b.txt", "kept")],
            },
          },
        }),
      ).toEqual([]);
    });

    it("reports nothing without previous records", () => {
      expect(run({ previous: undefined })).toEqual([]);
      expect(run({ previous: {} })).toEqual([]);
    });

    describe("ledger", () => {
      const pack = (
        files: { path: string; sha256: string | null }[],
        dropped?: (string | { path: string })[],
      ): Ledger => ({
        packs: [{ name: "extras", files, ...(dropped ? { dropped } : {}) }],
      });
      const prevLedger = pack([
        { path: "p.txt", sha256: C },
        { path: "q.txt", sha256: C },
      ]);
      const now = pack([{ path: "p.txt", sha256: C }]);
      const tree = { "a.txt": B, "p.txt": C };

      it.each([
        ["a ledger without the pack", { packs: [] }],
        ["an undefined ledger", undefined],
      ])("reports a pack that %s no longer lists", (_name, ledger) => {
        const out = run({ ledger, previous: { ledger: prevLedger }, tree });
        expect(out).toHaveLength(1);
        expect(out[0]?.message).toContain("extras");
        expect(out[0]?.message).toContain("no longer lists");
      });

      it("reports a file the pack's new entry lacks, naming the path", () => {
        const out = run({
          ledger: now,
          previous: { ledger: prevLedger },
          tree,
        });
        expect(out).toHaveLength(1);
        expect(out[0]?.message).toContain("q.txt");
        expect(out[0]?.message).toContain("no longer records");
      });

      it.each(["delete", "rename"] as const)(
        "does not report a pack file a %s op removed",
        (kind) => {
          const entry = planFile({ path: "q.txt", action: "remove" });
          const removed: Op = {
            entry,
            kind,
            target: kind === "delete" ? "q.txt" : "r.txt",
            merged: false,
          };
          expect(
            run({
              ledger: now,
              previous: { ledger: prevLedger },
              ops: [op(), removed],
              tree,
            }),
          ).toEqual([]);
        },
      );

      it.each([
        ["a string", ["q.txt"]],
        ["an object", [{ path: "q.txt" }]],
      ])("counts a file listed in dropped as %s as recorded", (_n, dropped) => {
        expect(
          run({
            ledger: pack([{ path: "p.txt", sha256: C }], dropped),
            previous: { ledger: prevLedger },
            tree,
          }),
        ).toEqual([]);
      });
    });

    describe("a pack file that moved to the baseline (ledger)", () => {
      const prevLedger: Ledger = {
        packs: [
          {
            name: "extras",
            files: [
              { path: "p.txt", sha256: C },
              { path: "q.txt", sha256: C },
            ],
          },
        ],
      };
      const now: Ledger = {
        packs: [{ name: "extras", files: [{ path: "p.txt", sha256: C }] }],
      };
      const tree = { "a.txt": B, "p.txt": C, "q.txt": B };
      const lockWith = (source: string, status: string): Lock => ({
        baseVersion: VERSION,
        files: [
          { path: "a.txt", source: "core", baseSha256: B, status: "installed" },
          {
            path: "q.txt",
            source,
            baseSha256: B,
            status,
          },
        ],
      });
      /** The findings about the ledger losing q.txt. */
      const lost = (lock: Lock): Finding[] =>
        run({
          lock,
          ledger: now,
          previous: { ledger: prevLedger },
          tree,
        }).filter(
          (finding) =>
            finding.message.includes("q.txt") &&
            finding.message.includes("no longer records"),
        );

      it("does not report a file the new lock records as an installed core file", () => {
        expect(lost(lockWith("core", "installed"))).toEqual([]);
      });

      it("reports it when the lock does not record the path at all", () => {
        const lock: Lock = {
          baseVersion: VERSION,
          files: [
            {
              path: "a.txt",
              source: "core",
              baseSha256: B,
              status: "installed",
            },
          ],
        };
        expect(lost(lock)).toHaveLength(1);
      });

      it("reports it when the lock records it with another pack's source", () => {
        expect(lost(lockWith("pack:other", "installed"))).toHaveLength(1);
      });

      it.each(["kept", "declined", "removed"])(
        "reports it when the lock records the core file with status %s",
        (status) => {
          expect(lost(lockWith("core", status))).toHaveLength(1);
        },
      );
    });

    describe("an invalid record", () => {
      it("gives one finding with the reason for an invalid lock, and nothing derived", () => {
        const out = run({
          lock: { invalid: "the lock is not valid JSON" },
          previous: { lock: prevLock },
          tree: {},
        });
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ property: "G3", severity: "blocking" });
        expect(out[0]?.message).toContain("the lock is not valid JSON");
        expect(out[0]?.message).not.toContain("records base none");
        expect(out[0]?.message).not.toContain("no longer");
      });

      it("gives one finding with the reason for an invalid ledger, and nothing derived", () => {
        const out = run({
          ledger: { invalid: "the ledger is not valid JSON" },
          previous: {
            ledger: {
              packs: [
                { name: "extras", files: [{ path: "p.txt", sha256: C }] },
              ],
            },
          },
          tree: { "a.txt": B },
        });
        expect(out).toHaveLength(1);
        expect(out[0]?.message).toContain("the ledger is not valid JSON");
        expect(out[0]?.message).not.toContain("no longer");
      });
    });
  });
});

describe("checkUntouchedPlan", () => {
  const LOCK = "f".repeat(64);

  function file(over: Partial<UntouchedFile> = {}): UntouchedFile {
    return {
      path: "a.txt",
      source: "core",
      action: "take",
      reason: "changed only upstream",
      baseSha256: A,
      oursSha256: A,
      ...over,
    };
  }

  function check(
    files: UntouchedFile[],
    opts: { lockSha256?: string | null; packs?: string[] } = {},
  ): Finding[] {
    const { lockSha256 = LOCK, packs = [] } = opts;
    return lib.checkUntouchedPlan({
      repo,
      command,
      plan: { base: { lockSha256 }, files },
      packs,
    });
  }

  it("is clean for untouched files, an undefined plan and no files", () => {
    expect(check([file(), file({ path: "b.txt", action: "take" })])).toEqual(
      [],
    );
    expect(
      lib.checkUntouchedPlan({ repo, command, plan: undefined, packs: [] }),
    ).toEqual([]);
    expect(check([])).toEqual([]);
  });

  it.each(["conflict", "review", "merge"])(
    "reports a %s action, naming the path and action",
    (action) => {
      const out = check([file({ action })]);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({
        property: "G3",
        severity: "blocking",
        repo,
        command,
      });
      expect(out[0]?.message).toContain("a.txt");
      expect(out[0]?.message).toContain(action);
      expect(out[0]?.message).toContain("nobody edited");
    },
  );

  it("reports a file whose ours and base hashes are both set and differ", () => {
    const out = check([file({ oursSha256: C })]);
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("nobody edited");
  });

  it("never reports a current entry, even when ours differs from base", () => {
    expect(check([file({ action: "current", oursSha256: C })])).toEqual([]);
  });

  it("still reports a keep entry whose ours differs from base", () => {
    const out = check([file({ action: "keep", oursSha256: C })]);
    expect(out).toHaveLength(1);
    expect(out[0]?.message).toContain("keep");
    expect(out[0]?.message).toContain("nobody edited");
  });

  it.each([
    ["ours is null", { oursSha256: null }],
    ["base is null", { baseSha256: null }],
  ])("does not report a differing hash when %s", (_name, over) => {
    expect(check([file(over)])).toEqual([]);
  });

  it("gives one finding per file", () => {
    const out = check([
      file({ path: "a.txt", action: "conflict" }),
      file({ path: "b.txt", oursSha256: C }),
      file({ path: "c.txt" }),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]?.message).toContain("a.txt");
    expect(out[1]?.message).toContain("b.txt");
  });

  describe("a project from before 1.6.0 (no lock)", () => {
    const skillFile = (over: Partial<UntouchedFile> = {}) =>
      file({
        path: "skill.md",
        source: "skill",
        baseSha256: null,
        oursSha256: C,
        action: "conflict",
        ...over,
      });

    it("exempts a skill file with no recorded base", () => {
      expect(check([skillFile()], { lockSha256: null })).toEqual([]);
    });

    it("does not exempt that file when the project has a lock", () => {
      expect(check([skillFile()])).toHaveLength(1);
    });

    it("does not exempt a skill file that has a base", () => {
      expect(
        check([skillFile({ baseSha256: A })], { lockSha256: null }),
      ).toHaveLength(1);
    });

    it("does not exempt a core file with no base", () => {
      expect(
        check([skillFile({ source: "core" })], { lockSha256: null }),
      ).toHaveLength(1);
    });

    it.each([
      ".claude/settings.json",
      "package.json",
      "bin/lib/verify-steps.packs.json",
    ])("exempts pack wiring %s when packs are installed", (path) => {
      const wired = file({ path, action: "merge", oursSha256: C });
      expect(check([wired], { lockSha256: null, packs: ["extra"] })).toEqual(
        [],
      );
    });

    it("does not exempt pack wiring when no pack is installed", () => {
      const wired = file({ path: "package.json", oursSha256: C });
      expect(check([wired], { lockSha256: null, packs: [] })).toHaveLength(1);
    });

    it("does not exempt pack wiring when the project has a lock", () => {
      const wired = file({ path: "package.json", oursSha256: C });
      expect(check([wired], { packs: ["extra"] })).toHaveLength(1);
    });

    it("does not exempt another file when packs are installed", () => {
      const other = file({ oursSha256: C });
      expect(
        check([other], { lockSha256: null, packs: ["extra"] }),
      ).toHaveLength(1);
    });
  });
});

describe("checkPluginCopies", () => {
  const GUARD = ".claude/hooks/guard-secret-writes.mjs";
  const SKILL = ".claude/skills/customize/SKILL.md";
  const POST_EDIT = ".claude/hooks/post-edit-verify.mjs";

  /** Settings that register each hook file the way the baseline does. */
  const registering = (...files: string[]) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: "Write",
          hooks: files.map((file) => ({
            type: "command",
            command: "node",
            args: [`\${CLAUDE_PROJECT_DIR}/${file}`],
          })),
        },
      ],
    },
  });

  const asMap = (files: Record<string, string>): Map<string, string> =>
    new Map(Object.entries(files));

  const run = (
    over: Partial<Parameters<ReplayUpgradeLib["checkPluginCopies"]>[0]> = {},
  ): Finding[] =>
    lib.checkPluginCopies({
      repo,
      command,
      settings: registering(POST_EDIT),
      before: { [POST_EDIT]: A },
      tree: { [POST_EDIT]: A },
      confirmed: false,
      lockless: false,
      packs: [],
      ...over,
    });

  it("reports nothing for a consistent project", () => {
    expect(run()).toEqual([]);
  });

  it("reports a G3 finding carrying the repo and command for a registered hook missing on disk", () => {
    const found = run({ settings: registering(POST_EDIT, GUARD) });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      property: "G3",
      repo,
      command,
    });
    expect(found[0]?.message).toContain(GUARD);
    expect(found[0]?.message).toContain("not on disk");
  });

  it("finds a hook named in a command string as well as in args", () => {
    const found = run({
      settings: {
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: `node ${GUARD}` }] }],
        },
      },
    });
    expect(found.map((f) => f.message).join("\n")).toContain(GUARD);
  });

  it("accepts a registered hook that is on disk, as a Map tree too", () => {
    expect(
      run({
        settings: registering(POST_EDIT, GUARD),
        before: asMap({ [POST_EDIT]: A, [GUARD]: B }),
        tree: asMap({ [POST_EDIT]: A, [GUARD]: B }),
      }),
    ).toEqual([]);
  });

  it("reports missing settings", () => {
    const found = run({ settings: undefined });
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain(".claude/settings.json");
    expect(found[0]?.message).toContain("missing");
  });

  it("reports invalid settings with the reason", () => {
    const found = run({ settings: { invalid: "Unexpected token }" } });
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("Unexpected token }");
  });

  describe("without confirmation", () => {
    it.each([
      ["a guard", GUARD],
      ["a /customize file", SKILL],
    ])("reports %s that was there before and is gone", (_label, path) => {
      const found = run({
        before: { [POST_EDIT]: A, [path]: B },
        tree: { [POST_EDIT]: A },
      });
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toContain(path);
      expect(found[0]?.message).toContain("nobody confirmed the plugin");
    });

    it("reports a lost guard when before and tree are Maps", () => {
      const found = run({
        before: asMap({ [POST_EDIT]: A, [GUARD]: B }),
        tree: asMap({ [POST_EDIT]: A }),
      });
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toContain(GUARD);
    });

    it("ignores a guard the project never had and a lost file that is not a plugin copy", () => {
      expect(
        run({
          before: { [POST_EDIT]: A, "src/x.ts": B },
          tree: {},
          settings: { hooks: {} },
        }),
      ).toEqual([]);
    });

    it("accepts a project that kept every copy", () => {
      expect(
        run({
          before: { [POST_EDIT]: A, [GUARD]: B, [SKILL]: C },
          tree: { [POST_EDIT]: A, [GUARD]: B, [SKILL]: C },
        }),
      ).toEqual([]);
    });
  });

  describe("with the plugin confirmed", () => {
    it.each([
      ["a guard", GUARD],
      ["a /customize file", SKILL],
    ])("reports %s that is still there", (_label, path) => {
      const found = run({
        confirmed: true,
        before: { [POST_EDIT]: A, [path]: B },
        tree: { [POST_EDIT]: A, [path]: B },
      });
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toContain(path);
      expect(found[0]?.message).toContain("plugin is confirmed");
    });

    it("reports a leftover copy in a Map tree", () => {
      const found = run({
        confirmed: true,
        tree: asMap({ [POST_EDIT]: A, [GUARD]: B }),
      });
      expect(found).toHaveLength(1);
    });

    it("accepts a bare project that lost every copy and keeps post-edit-verify", () => {
      expect(
        run({
          confirmed: true,
          before: { [POST_EDIT]: A, [GUARD]: B, [SKILL]: C },
          tree: { [POST_EDIT]: A },
        }),
      ).toEqual([]);
    });

    it("does not report a lost guard as missing, because losing it is the point", () => {
      expect(
        run({
          confirmed: true,
          before: { [GUARD]: B },
          tree: { [POST_EDIT]: A },
        }),
      ).toEqual([]);
    });

    it("exempts a lockless project, whose copies have no record to remove", () => {
      expect(
        run({
          confirmed: true,
          lockless: true,
          tree: { [POST_EDIT]: A, [GUARD]: B, [SKILL]: C },
        }),
      ).toEqual([]);
    });

    it("exempts a project with packs, one of which may own a guard", () => {
      expect(
        run({
          confirmed: true,
          packs: ["harness-extras"],
          tree: { [POST_EDIT]: A, [GUARD]: B },
        }),
      ).toEqual([]);
    });

    it("still reports a registered hook missing from disk, even for an exempt project", () => {
      const found = run({
        confirmed: true,
        lockless: true,
        settings: registering(GUARD),
        tree: { [POST_EDIT]: A },
      });
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toContain("not on disk");
    });
  });
});
