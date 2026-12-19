// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `runRecordUpdate(options, deps?)`: `--record-update` reads the staging
 * `--update` wrote plus the project AFTER the apply, works out what happened
 * to each plan entry from the disk, and records it: the lock, the base
 * snapshot, the pack ledger; then removes the staging. Real files in a
 * per-test temp project, with a hand-written staging (see
 * `record-update-fixtures.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCK_FILE, serializeLock } from "../src/lock.js";
import { runRecordUpdate } from "../src/record-update.js";
import { runUpdate } from "../src/update.js";
import type { RecordUpdateOptions } from "../src/record-update.js";
import { snapshotTree } from "./add-pack-fixtures.js";
import {
  LEDGER,
  NOW,
  NOW_ISO,
  OLD,
  RUN,
  UPDATE,
  basePath,
  build,
  has,
  installed,
  lockRecord,
  manifestOf,
  read,
  readLedger,
  readLockOf,
  sha,
} from "./record-update-fixtures.js";
import type { Built, EntrySpec, Spec } from "./record-update-fixtures.js";
import { bootstrapFresh, simulateOlder } from "./update-classify-fixtures.js";
import {
  RUNNING,
  TAKE,
  changeLockFiles,
  planEntry,
  readPlan,
  updateDeps,
} from "./update-fixtures.js";

const T = "theirs\n";
const O = "ours\n";
const X = "other\n";

const dirs: string[] = [];
let log: MockInstance<typeof console.log>;

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function make(spec: Spec): Built {
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const built = build(spec);
  dirs.push(built.dir);
  return built;
}

function record(
  built: Built,
  flags: { kept?: string[]; skipped?: string[] } = {},
): number {
  const options: RecordUpdateOptions = { targetDir: built.dir, ...flags };
  return runRecordUpdate(options, { runningVersion: RUN, now: () => NOW });
}

const output = (): string =>
  log.mock.calls.map((call) => call.map(String).join(" ")).join("\n");

const summary = (counts: string): string =>
  `recorded update ${OLD} -> ${RUN}: ${counts}`;

const entry = (e: Partial<EntrySpec> & { path: string }): EntrySpec => ({
  action: "take",
  ours: O,
  theirs: T,
  ...e,
});

describe("runRecordUpdate: the outcome of each plan entry", () => {
  type Row = [
    string,
    EntrySpec,
    Record<string, string>,
    { kept?: string[]; skipped?: string[] },
    string,
  ];
  const rename = entry({ path: "a.txt", action: "rename", renamedTo: "b.txt" });
  const gone = entry({ path: "p.txt", action: "delete", theirs: null });
  const rows: Row[] = [
    [
      "1: --skipped",
      entry({ path: "p.txt" }),
      { "p.txt": O },
      { skipped: ["p.txt"] },
      "1 skipped",
    ],
    [
      "2: --kept",
      entry({ path: "p.txt" }),
      { "p.txt": O },
      { kept: ["p.txt"] },
      "1 kept",
    ],
    [
      "3: --kept on a deletion is skipped",
      gone,
      { "p.txt": O },
      { kept: ["p.txt"] },
      "1 skipped",
    ],
    [
      "3: --kept on a null theirs is skipped",
      entry({ path: "p.txt", action: "conflict", theirs: null }),
      { "p.txt": O },
      { kept: ["p.txt"] },
      "1 skipped",
    ],
    ["4: deletion, file gone", gone, {}, {}, "1 deleted"],
    [
      "4: null theirs on a conflict, file gone",
      entry({ path: "p.txt", action: "conflict", theirs: null }),
      {},
      {},
      "1 deleted",
    ],
    ["5: deletion, file still there", gone, { "p.txt": O }, {}, "1 skipped"],
    [
      "6: rename, new path holds theirs",
      rename,
      { "b.txt": T },
      {},
      "1 applied",
    ],
    ["7: rename, new path holds ours", rename, { "b.txt": O }, {}, "1 kept"],
    [
      "8: rename, new path holds other content",
      rename,
      { "b.txt": X },
      {},
      "1 resolved",
    ],
    [
      "9: rename, old path still there",
      rename,
      { "a.txt": O },
      {},
      "1 skipped",
    ],
    [
      "10: holds theirs",
      entry({ path: "p.txt" }),
      { "p.txt": T },
      {},
      "1 applied",
    ],
    [
      "11: holds ours",
      entry({ path: "p.txt" }),
      { "p.txt": O },
      {},
      "1 skipped",
    ],
    [
      "11: an add that was not made",
      entry({ path: "p.txt", action: "add", ours: null }),
      {},
      {},
      "1 skipped",
    ],
    [
      "12: holds other content",
      entry({ path: "p.txt" }),
      { "p.txt": X },
      {},
      "1 resolved",
    ],
  ];

  it.each(rows)("row %s", (_name, spec, disk, flags, counts) => {
    const built = make({ entries: [spec], disk });
    expect(record(built, flags)).toBe(0);
    expect(output()).toContain(summary(counts));
  });

  it("omits zero counts and orders applied, resolved, kept, skipped, deleted", () => {
    const built = make({
      entries: [
        entry({ path: "a.txt" }),
        entry({ path: "b.txt" }),
        entry({ path: "c.txt" }),
        entry({ path: "d.txt" }),
        entry({ path: "e.txt", action: "delete", theirs: null }),
      ],
      disk: { "a.txt": T, "b.txt": X, "c.txt": O, "d.txt": O },
    });
    record(built, { kept: ["c.txt"] });
    expect(output()).toContain(
      summary("1 applied, 1 resolved, 1 kept, 1 skipped, 1 deleted"),
    );
  });

  it("says nothing to record when every entry is current", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "current", theirs: O })],
      disk: { "p.txt": O },
    });
    record(built);
    expect(output()).toContain(summary("nothing to record"));
  });
});

describe("runRecordUpdate: the lock", () => {
  it("records an applied file installed at theirs, with lock-next's source", () => {
    const built = make({
      entries: [entry({ path: "p.txt", source: "core" })],
      disk: { "p.txt": T },
      prevLock: [installed("p.txt", sha(O))],
      nextLock: [installed("p.txt", sha(T), "skill")],
    });
    record(built);
    expect(lockRecord(built.dir, "p.txt")).toEqual({
      path: "p.txt",
      source: "skill",
      baseSha256: sha(T),
      status: "installed",
    });
  });

  it("falls back to the entry's source when lock-next has no record", () => {
    const built = make({
      entries: [entry({ path: "p.txt", source: "pack:demo" })],
      disk: { "p.txt": T },
    });
    record(built);
    expect(lockRecord(built.dir, "p.txt")).toEqual({
      path: "p.txt",
      source: "pack:demo",
      baseSha256: sha(T),
      status: "installed",
    });
  });

  it("records a resolved file installed at theirs, not at the owner's bytes", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "merge" })],
      disk: { "p.txt": X },
    });
    record(built);
    expect(lockRecord(built.dir, "p.txt")).toMatchObject({
      baseSha256: sha(T),
      status: "installed",
    });
  });

  it("records a kept file with status kept at theirs", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "conflict", default: "ask" })],
      disk: { "p.txt": O },
      prevLock: [installed("p.txt", sha(O))],
      nextLock: [installed("p.txt", sha(O))],
    });
    record(built, { kept: ["p.txt"] });
    expect(lockRecord(built.dir, "p.txt")).toEqual({
      path: "p.txt",
      source: "core",
      baseSha256: sha(T),
      status: "kept",
    });
  });

  it("moves a rename's record to renamedTo and drops the old path", () => {
    const built = make({
      entries: [entry({ path: "a.txt", action: "rename", renamedTo: "b.txt" })],
      disk: { "b.txt": T },
      prevLock: [installed("a.txt", sha(O))],
      nextLock: [
        installed("a.txt", sha(O)),
        installed("b.txt", sha(T), "skill"),
      ],
    });
    record(built);
    expect(lockRecord(built.dir, "a.txt")).toBeUndefined();
    expect(lockRecord(built.dir, "b.txt")).toEqual(
      installed("b.txt", sha(T), "skill"),
    );
  });

  it("records an ask-default rename applied at renamedTo as applied, installed at the new path only", () => {
    const built = make({
      entries: [
        entry({
          path: "a.txt",
          action: "rename",
          default: "ask",
          renamedTo: "b.txt",
        }),
      ],
      disk: { "b.txt": T },
      prevLock: [installed("a.txt", sha(O))],
      nextLock: [
        installed("a.txt", sha(O)),
        installed("b.txt", sha(T), "skill"),
      ],
    });
    record(built);
    expect(output()).toContain(summary("1 applied"));
    expect(lockRecord(built.dir, "a.txt")).toBeUndefined();
    expect(lockRecord(built.dir, "b.txt")).toMatchObject({
      baseSha256: sha(T),
      status: "installed",
    });
  });

  it("moves a kept rename's record to renamedTo at theirs, status kept", () => {
    const built = make({
      entries: [entry({ path: "a.txt", action: "rename", renamedTo: "b.txt" })],
      disk: { "b.txt": O },
      prevLock: [installed("a.txt", sha(O))],
    });
    record(built, { kept: ["a.txt"] });
    expect(lockRecord(built.dir, "a.txt")).toBeUndefined();
    expect(lockRecord(built.dir, "b.txt")).toMatchObject({
      baseSha256: sha(T),
      status: "kept",
    });
  });

  it("drops a deleted file's record", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "delete", theirs: null })],
      disk: {},
      prevLock: [installed("p.txt", sha(O)), installed("q.txt", sha(O))],
      nextLock: [installed("p.txt", sha(O)), installed("q.txt", sha(O))],
    });
    record(built);
    expect(lockRecord(built.dir, "p.txt")).toBeUndefined();
    expect(lockRecord(built.dir, "q.txt")).toBeDefined();
  });

  it.each(["take", "add", "merge", "delete", "rename"])(
    "puts the previous record back for a skipped default-apply %s entry",
    (action) => {
      const isDelete = action === "delete";
      const built = make({
        entries: [
          entry({
            path: "p.txt",
            action,
            theirs: isDelete ? null : T,
            ...(action === "rename" ? { renamedTo: "q.txt" } : {}),
          }),
        ],
        disk: { "p.txt": O },
        prevLock: [installed("p.txt", sha(O))],
        // lock-next assumed the default was applied
        nextLock: isDelete
          ? []
          : [installed(action === "rename" ? "q.txt" : "p.txt", sha(T))],
      });
      record(built);
      expect(lockRecord(built.dir, "p.txt")).toEqual(
        installed("p.txt", sha(O)),
      );
      expect(lockRecord(built.dir, "q.txt")).toBeUndefined();
    },
  );

  it("drops the record of a skipped default-apply add the previous lock had none of", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "add", ours: null })],
      disk: {},
      nextLock: [installed("p.txt", sha(T))],
    });
    record(built);
    expect(lockRecord(built.dir, "p.txt")).toBeUndefined();
  });

  it("leaves lock-next's record alone for a skipped entry whose default is not apply", () => {
    const next = installed("p.txt", sha(O));
    const built = make({
      entries: [entry({ path: "p.txt", action: "conflict", default: "ask" })],
      disk: { "p.txt": O },
      prevLock: [installed("p.txt", sha(X))],
      nextLock: [next],
    });
    record(built, { skipped: ["p.txt"] });
    expect(lockRecord(built.dir, "p.txt")).toEqual(next);
  });

  it("leaves lock-next's record alone for a skipped default-apply entry of another action", () => {
    const next = installed("p.txt", sha(O));
    const built = make({
      entries: [entry({ path: "p.txt", action: "review" })],
      disk: { "p.txt": O },
      prevLock: [installed("p.txt", sha(X))],
      nextLock: [next],
    });
    record(built);
    expect(lockRecord(built.dir, "p.txt")).toEqual(next);
  });

  it("stamps updatedAt from now() and keeps everything else as lock-next has it", () => {
    const built = make({
      entries: [entry({ path: "p.txt" })],
      disk: { "p.txt": T },
      nextLock: [installed("keep.txt", sha(O))],
    });
    record(built);
    const lock = readLockOf(built.dir);
    expect(lock.updatedAt).toBe(NOW_ISO);
    expect(lock.baseVersion).toBe(RUN);
    expect(lock.skip).toEqual(["README.md"]);
    expect(lock.tokens).toEqual({ PROJECT_NAME: "acme" });
    expect(lock.files.map((file) => file.path)).toEqual(["keep.txt", "p.txt"]);
    expect(read(built.dir, LOCK_FILE)).toBe(serializeLock(lock));
  });

  it("never records a null baseSha256 for a record it creates", () => {
    const built = make({
      entries: [
        entry({ path: "a.txt" }),
        entry({ path: "b.txt", action: "merge" }),
        entry({ path: "c.txt", action: "conflict", default: "ask" }),
      ],
      disk: { "a.txt": T, "b.txt": X, "c.txt": O },
    });
    record(built, { kept: ["c.txt"] });
    for (const path of ["a.txt", "b.txt", "c.txt"]) {
      expect(lockRecord(built.dir, path)?.baseSha256).not.toBeNull();
    }
  });
});

describe("runRecordUpdate: a clean merge the project already held (M3L-305)", () => {
  // The project already carried the change, so the clean merge returned the
  // project's own file and merged === ours.
  const mergeEntry = (merged: string): EntrySpec =>
    entry({ path: "ci.yml", action: "merge", merged });

  it("records a merge whose result equals the project's file as resolved", () => {
    const built = make({
      entries: [mergeEntry(O)],
      disk: { "ci.yml": O },
      prevLock: [installed("ci.yml", sha(X))],
      nextLock: [installed("ci.yml", sha(T))],
    });
    expect(record(built)).toBe(0);
    expect(output()).toContain(summary("1 resolved"));
    expect(lockRecord(built.dir, "ci.yml")).toEqual({
      path: "ci.yml",
      source: "core",
      baseSha256: sha(T),
      status: "installed",
    });
  });

  it("moves the base snapshot forward to theirs for it", () => {
    const built = make({
      entries: [mergeEntry(O)],
      disk: { "ci.yml": O },
      base: { "ci.yml": "stale base\n" },
    });
    record(built);
    expect(read(built.dir, basePath("ci.yml"))).toBe(T);
  });

  it("still skips a merge whose result differs from the project's file", () => {
    const built = make({
      entries: [mergeEntry("merged result\n")],
      disk: { "ci.yml": O },
      prevLock: [installed("ci.yml", sha(X))],
      nextLock: [installed("ci.yml", sha(T))],
    });
    record(built);
    expect(output()).toContain(summary("1 skipped"));
    expect(lockRecord(built.dir, "ci.yml")).toEqual(
      installed("ci.yml", sha(X)),
    );
  });

  it("records a merge whose result differs from the project's old file as resolved when the disk holds it", () => {
    // ours (O) differs from merged, so the "still ours" arm is not what fires.
    const merged = "merged result\n";
    const built = make({
      entries: [{ ...mergeEntry(merged), ours: O }],
      disk: { "ci.yml": merged },
      prevLock: [installed("ci.yml", sha(X))],
      nextLock: [installed("ci.yml", sha(T))],
    });
    expect(record(built)).toBe(0);
    expect(output()).toContain(summary("1 resolved"));
    expect(lockRecord(built.dir, "ci.yml")).toEqual(
      installed("ci.yml", sha(T)),
    );
  });

  it("records a JSON merge whose result equals the project's file as resolved", () => {
    const json = '{ "a": 1 }\n';
    const built = make({
      entries: [
        entry({ path: "settings.json", action: "merge", merged: json }),
      ],
      disk: { "settings.json": json },
      prevLock: [installed("settings.json", sha(X))],
      nextLock: [installed("settings.json", sha(T))],
    });
    expect(record(built)).toBe(0);
    expect(output()).toContain(summary("1 resolved"));
    expect(lockRecord(built.dir, "settings.json")).toEqual(
      installed("settings.json", sha(T)),
    );
  });

  it("honours --skipped on it", () => {
    const built = make({
      entries: [mergeEntry(O)],
      disk: { "ci.yml": O },
      prevLock: [installed("ci.yml", sha(X))],
      nextLock: [installed("ci.yml", sha(T))],
    });
    expect(record(built, { skipped: ["ci.yml"] })).toBe(0);
    expect(output()).toContain(summary("1 skipped"));
    expect(lockRecord(built.dir, "ci.yml")).toEqual(
      installed("ci.yml", sha(X)),
    );
  });
});

describe("runRecordUpdate: the base snapshot", () => {
  it.each([
    ["applied", T, false],
    ["resolved", X, false],
    ["kept", O, true],
  ])("writes the staged theirs bytes for a %s file", (_name, disk, isKept) => {
    const built = make({
      entries: [entry({ path: "dir/p.txt" })],
      disk: { "dir/p.txt": disk },
      base: { "dir/p.txt": "stale base\n" },
    });
    record(built, isKept ? { kept: ["dir/p.txt"] } : {});
    expect(read(built.dir, basePath("dir/p.txt"))).toBe(T);
  });

  it("writes a renamed file's base at renamedTo and removes the old base", () => {
    const built = make({
      entries: [entry({ path: "a.txt", action: "rename", renamedTo: "b.txt" })],
      disk: { "b.txt": T },
      base: { "a.txt": O },
    });
    record(built);
    expect(read(built.dir, basePath("b.txt"))).toBe(T);
    expect(has(built.dir, basePath("a.txt"))).toBe(false);
  });

  it("keeps a skipped rename's old base copy", () => {
    const built = make({
      entries: [entry({ path: "a.txt", action: "rename", renamedTo: "b.txt" })],
      disk: { "a.txt": O },
      base: { "a.txt": O },
    });
    record(built);
    expect(read(built.dir, basePath("a.txt"))).toBe(O);
    expect(has(built.dir, basePath("b.txt"))).toBe(false);
  });

  it("removes a deleted file's base copy", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "delete", theirs: null })],
      disk: {},
      base: { "p.txt": O },
    });
    record(built);
    expect(has(built.dir, basePath("p.txt"))).toBe(false);
  });

  it("tolerates a deleted file that had no base copy", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "delete", theirs: null })],
      disk: {},
    });
    expect(record(built)).toBe(0);
    expect(has(built.dir, basePath("p.txt"))).toBe(false);
  });

  it("copies the project file to its base path for a current entry that is present", () => {
    const built = make({
      entries: [entry({ path: "p.txt", action: "current", theirs: O })],
      disk: { "p.txt": O },
    });
    record(built);
    expect(read(built.dir, basePath("p.txt"))).toBe(O);
  });

  it("writes no base copy for a current entry whose file is absent", () => {
    const built = make({
      entries: [
        entry({ path: "p.txt", action: "current", theirs: null, ours: null }),
      ],
      disk: {},
    });
    record(built);
    expect(has(built.dir, basePath("p.txt"))).toBe(false);
  });

  it("leaves a skipped file's base copy alone", () => {
    const built = make({
      entries: [entry({ path: "p.txt" })],
      disk: { "p.txt": O },
      base: { "p.txt": "old base\n" },
    });
    record(built);
    expect(read(built.dir, basePath("p.txt"))).toBe("old base\n");
  });
});

describe("runRecordUpdate: the ledger", () => {
  const files = [
    { path: "a.txt", sha256: sha("old a") },
    { path: "b.txt", sha256: sha("old b") },
    { path: "c.txt", sha256: sha("old c") },
  ];
  const otherEntry = { name: "other", via: "add-pack", files: [], keep: 1 };
  const demo = (
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    name: "demo",
    installedAt: "2020-01-01T00:00:00.000Z",
    via: "add-pack",
    cliVersion: "0.1.0",
    manifestSha256: sha("old manifest"),
    extraKey: "kept",
    files,
    wiring: { applied: ["packageScripts:old"], skipped: [] },
    dropped: [],
    ...extra,
  });
  const ledgerOf = (...packs: unknown[]): unknown => ({
    schemaVersion: 1,
    top: "level",
    packs,
  });

  it("does not write the ledger when no pack is updated", () => {
    const ledger = ledgerOf(demo(), otherEntry);
    const built = make({
      entries: [entry({ path: "core.txt" })],
      disk: { "core.txt": T },
      ledger,
      packs: [{ name: "demo", outdated: false }],
    });
    const before = read(built.dir, LEDGER);
    record(built);
    expect(read(built.dir, LEDGER)).toBe(before);
  });

  it("does not create a ledger when none exists and no pack is updated", () => {
    const built = make({
      entries: [entry({ path: "core.txt" })],
      disk: { "core.txt": T },
    });
    record(built);
    expect(has(built.dir, LEDGER)).toBe(false);
  });

  it("does not touch a pack whose entries were all skipped", () => {
    const built = make({
      entries: [entry({ path: "a.txt", source: "pack:demo" })],
      disk: { "a.txt": O },
      ledger: ledgerOf(demo()),
    });
    const before = read(built.dir, LEDGER);
    record(built);
    expect(read(built.dir, LEDGER)).toBe(before);
  });

  describe("an outdated pack", () => {
    const wiring = {
      settings: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "node a.mjs", timeout: 5 }],
          },
        ],
      },
      packageScripts: { lint: "eslint ." },
      verifySteps: [{ id: "step", group: "lint", name: "S", cmd: ["true"] }],
    };
    const spec = (): Spec => ({
      entries: [
        entry({ path: "a.txt", source: "pack:demo" }), // applied
        entry({ path: "b.txt", source: "pack:demo" }), // skipped
        entry({
          path: "c.txt",
          source: "pack:demo",
          action: "delete",
          theirs: null,
        }), // deleted
        entry({
          path: "d.txt",
          source: "pack:demo",
          action: "current",
          theirs: O,
        }),
        entry({
          path: "e.txt",
          source: "pack:demo",
          action: "add",
          ours: null,
        }), // skipped, absent
        entry({
          path: "f.txt",
          source: "pack:demo",
          action: "rename",
          renamedTo: "g.txt",
        }), // applied
        entry({ path: "h.txt", source: "pack:demo", action: "merge" }), // resolved
        entry({ path: "core.txt" }),
      ],
      disk: {
        "a.txt": T,
        "b.txt": O,
        "d.txt": O,
        "g.txt": T,
        "h.txt": X,
        "core.txt": T,
        ".claude/settings.json": JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: "Bash",
                hooks: [{ type: "command", command: "node a.mjs", timeout: 5 }],
              },
            ],
          },
        }),
        "package.json": JSON.stringify({ scripts: { lint: "eslint ." } }),
      },
      packs: [{ name: "demo", outdated: true }],
      manifests: { demo: manifestOf("demo", wiring) },
      ledger: ledgerOf(
        otherEntry,
        demo({
          files: [...files, { path: "c.txt", sha256: sha(O) }],
          dropped: [
            { path: "g.txt", reason: "gone" },
            { path: "z.txt", reason: "still gone" },
          ],
        }),
      ),
    });

    it("rebuilds files from the plan's entries for the pack, in plan order", () => {
      const built = make(spec());
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      const demoEntry = entries.find((p) => p["name"] === "demo");
      expect(demoEntry?.["files"]).toEqual([
        { path: "a.txt", sha256: sha(T) },
        { path: "b.txt", sha256: null },
        { path: "d.txt", sha256: sha(O) },
        { path: "g.txt", sha256: sha(T) },
        { path: "h.txt", sha256: sha(X) },
      ]);
    });

    it("sets installedAt, via, cliVersion and manifestSha256, keeping other keys", () => {
      const built = make(spec());
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      const demoEntry = entries.find((p) => p["name"] === "demo");
      expect(demoEntry).toMatchObject({
        installedAt: NOW_ISO,
        via: "update",
        cliVersion: RUN,
        manifestSha256: sha(built.manifestBytes["demo"] ?? ""),
        extraKey: "kept",
      });
    });

    it("keeps dropped entries whose path is not now in files", () => {
      const built = make(spec());
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      expect(entries.find((p) => p["name"] === "demo")?.["dropped"]).toEqual([
        { path: "z.txt", reason: "still gone" },
      ]);
    });

    // M3L-350: a dropped path the owner kept as their own is not the pack's.
    it.each([["keep"], ["review"]] as const)(
      "leaves a dropped path with the project's own file (%s, skipped) in dropped and out of files",
      (action) => {
        const built = make({
          entries: [
            entry({
              path: "own.txt",
              source: "pack:demo",
              action,
              default: "skip",
            }),
          ],
          disk: { "own.txt": O },
          packs: [{ name: "demo", outdated: true }],
          manifests: { demo: manifestOf("demo") },
          ledger: ledgerOf(
            demo({
              files: [],
              dropped: [{ path: "own.txt", reason: "not in the project" }],
            }),
          ),
        });
        record(built);
        const entries = readLedger(built.dir)["packs"] as Record<
          string,
          unknown
        >[];
        const demoEntry = entries.find((p) => p["name"] === "demo");
        expect(demoEntry?.["dropped"]).toEqual([
          { path: "own.txt", reason: "not in the project" },
        ]);
        expect(demoEntry?.["files"]).toEqual([]);
      },
    );

    it("observes the wiring from the project", () => {
      const built = make(spec());
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      expect(entries.find((p) => p["name"] === "demo")?.["wiring"]).toEqual({
        applied: ["settings:PreToolUse", "packageScripts:lint"],
        skipped: [
          {
            item: "verifySteps:step",
            reason:
              "the project does not hold this pack's value for it after the update",
          },
        ],
      });
    });

    it("leaves other entries unchanged and in place, and writes the canonical text", () => {
      const built = make(spec());
      record(built);
      const ledger = readLedger(built.dir);
      expect(ledger["top"]).toBe("level");
      expect(ledger["schemaVersion"]).toBe(1);
      const entries = ledger["packs"] as Record<string, unknown>[];
      expect(entries[0]).toEqual(otherEntry);
      expect(entries[1]?.["name"]).toBe("demo");
      expect(read(built.dir, LEDGER)).toBe(
        `${JSON.stringify(ledger, null, 2)}\n`,
      );
    });

    it("invents no entry for an outdated pack the ledger does not list", () => {
      const s = spec();
      const built = make({ ...s, ledger: ledgerOf(otherEntry) });
      const before = read(built.dir, LEDGER);
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      expect(entries.map((p) => p["name"])).toEqual(["other"]);
      expect(JSON.parse(read(built.dir, LEDGER))).toEqual(JSON.parse(before));
    });

    it("records a wiring item as skipped with a reason when its file is unreadable", () => {
      const s = spec();
      const built = make({
        ...s,
        disk: { ...s.disk, "package.json": "{ not json" },
      });
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      const skipped = (
        entries.find((p) => p["name"] === "demo")?.["wiring"] as {
          skipped: { item: string; reason: string }[];
        }
      ).skipped;
      const script = skipped.find((s2) => s2.item === "packageScripts:lint");
      expect(script?.reason).toBe("package.json could not be read");
    });

    it("keeps the old manifestSha256 when no manifest is staged", () => {
      const s = spec();
      const { manifests: _omitted, ...rest } = s;
      const built = make(rest);
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      expect(
        entries.find((p) => p["name"] === "demo")?.["manifestSha256"],
      ).toBe(sha("old manifest"));
    });
  });

  describe("a touched pack that is not outdated", () => {
    const spec = (): Spec => ({
      entries: [
        entry({ path: "a.txt", source: "pack:demo" }), // applied: sha refreshed
        entry({
          path: "b.txt",
          source: "pack:demo",
          action: "rename",
          renamedTo: "b2.txt",
        }),
        entry({
          path: "c.txt",
          source: "pack:demo",
          action: "delete",
          theirs: null,
        }),
        entry({
          path: "n.txt",
          source: "pack:demo",
          action: "add",
          ours: null,
        }),
        entry({ path: "s.txt", source: "pack:demo" }), // skipped: untouched
      ],
      disk: { "a.txt": T, "b2.txt": T, "n.txt": T, "s.txt": O },
      packs: [{ name: "demo", outdated: false }],
      ledger: ledgerOf(
        demo({
          files: [...files, { path: "s.txt", sha256: sha(O) }],
          dropped: [
            { path: "n.txt", reason: "was dropped" },
            { path: "k.txt", reason: "kept dropped" },
          ],
        }),
      ),
    });

    it("updates only the written files' records and keeps wiring unchanged", () => {
      const built = make(spec());
      record(built);
      const entries = readLedger(built.dir)["packs"] as Record<
        string,
        unknown
      >[];
      const demoEntry = entries.find((p) => p["name"] === "demo");
      // The order of an added or renamed record is not part of the contract.
      const recorded = (
        demoEntry?.["files"] as { path: string; sha256: string | null }[]
      )
        .slice()
        .sort((x, y) => x.path.localeCompare(y.path));
      expect(recorded).toEqual([
        { path: "a.txt", sha256: sha(T) },
        { path: "b2.txt", sha256: sha(T) },
        { path: "n.txt", sha256: sha(T) },
        { path: "s.txt", sha256: sha(O) },
      ]);
      expect(demoEntry?.["wiring"]).toEqual({
        applied: ["packageScripts:old"],
        skipped: [],
      });
      expect(demoEntry).toMatchObject({
        via: "update",
        cliVersion: RUN,
        installedAt: NOW_ISO,
        manifestSha256: sha("old manifest"),
        extraKey: "kept",
      });
      expect(demoEntry?.["dropped"]).toEqual([
        { path: "k.txt", reason: "kept dropped" },
      ]);
    });
  });

  it("invents no entry for a touched pack the ledger does not list", () => {
    const built = make({
      entries: [entry({ path: "a.txt", source: "pack:ghost" })],
      disk: { "a.txt": T },
      ledger: ledgerOf(otherEntry),
    });
    record(built);
    const entries = readLedger(built.dir)["packs"] as Record<string, unknown>[];
    expect(entries.map((p) => p["name"])).toEqual(["other"]);
  });

  it("re-records a pack touched only by a deleted file", () => {
    const built = make({
      entries: [
        entry({
          path: "c.txt",
          source: "pack:demo",
          action: "delete",
          theirs: null,
        }),
      ],
      disk: {},
      ledger: ledgerOf(demo()),
    });
    record(built);
    const entries = readLedger(built.dir)["packs"] as Record<string, unknown>[];
    const paths = (entries[0]?.["files"] as { path: string }[]).map(
      (f) => f.path,
    );
    expect(paths).toEqual(["a.txt", "b.txt"]);
    expect(entries[0]?.["via"]).toBe("update");
  });
});

describe("runRecordUpdate: output and clean-up", () => {
  it("returns 0, removes the staging and prints the re-recorded packs sorted", () => {
    const pack = (name: string): Record<string, unknown> => ({
      name,
      installedAt: "2020-01-01T00:00:00.000Z",
      via: "add-pack",
      cliVersion: "0.1.0",
      manifestSha256: sha("m"),
      files: [],
      wiring: { applied: [], skipped: [] },
      dropped: [],
    });
    const built = make({
      entries: [entry({ path: "a.txt", source: "pack:zeta" })],
      disk: { "a.txt": T },
      packs: [{ name: "alpha", outdated: true }],
      manifests: { alpha: manifestOf("alpha") },
      ledger: { schemaVersion: 1, packs: [pack("zeta"), pack("alpha")] },
    });
    expect(record(built)).toBe(0);
    expect(output()).toContain("re-recorded packs: alpha, zeta");
    expect(has(built.dir, UPDATE)).toBe(false);
    expect(has(built.dir, ".groundwork")).toBe(true);
  });

  it("prints no re-recorded line when no pack was updated", () => {
    const built = make({
      entries: [entry({ path: "a.txt" })],
      disk: { "a.txt": T },
    });
    record(built);
    expect(output()).not.toContain("re-recorded packs");
  });

  it("changes nothing outside .groundwork/", () => {
    const built = make({
      entries: [entry({ path: "a.txt" })],
      disk: { "a.txt": T, "other.txt": "unrelated\n" },
    });
    const before = snapshotTree(built.dir);
    record(built);
    const after = snapshotTree(built.dir);
    const outside = (snap: Record<string, string>): Record<string, string> =>
      Object.fromEntries(
        Object.entries(snap).filter(([key]) => !key.startsWith(".groundwork")),
      );
    expect(outside(after)).toEqual(outside(before));
  });

  it("defaults the running version and clock when no deps are given", () => {
    const built = make({
      entries: [entry({ path: "a.txt" })],
      disk: { "a.txt": T },
    });
    // The fixture's plan names RUN, not the real CLI version, so the
    // version check refuses it: the default is the real CLI's version.
    expect(() => runRecordUpdate({ targetDir: built.dir })).toThrowError(
      /99\.0\.0/,
    );
  });
});

// M3L-350: an entry the update left alone, whose file was edited after
// --update, was not applied: it must never become an installed record.
describe("runRecordUpdate: an entry the update left alone and the owner edited", () => {
  const P = "own.txt";
  const listedSkip = {
    path: P,
    source: "core",
    baseSha256: sha(O),
    status: "declined",
  } as const;

  it.each([["keep"], ["skip"]] as const)(
    "records nothing for an unlisted %s entry holding neither ours nor theirs",
    (action) => {
      const built = make({
        entries: [entry({ path: P, action, default: "skip" })],
        disk: { [P]: X },
      });
      expect(record(built)).toBe(0);
      expect(lockRecord(built.dir, P)).toBeUndefined();
      expect(output()).toContain(summary("1 skipped"));
      expect(has(built.dir, basePath(P))).toBe(false);
    },
  );

  it.each([
    ["keep", installed(P, sha(O))],
    ["skip", listedSkip],
  ] as const)(
    "leaves the lock-next record of a listed %s entry exactly as it is",
    (action, listed) => {
      const built = make({
        entries: [entry({ path: P, action, default: "skip" })],
        disk: { [P]: X },
        prevLock: [listed],
        nextLock: [listed],
      });
      expect(record(built)).toBe(0);
      expect(lockRecord(built.dir, P)).toEqual(listed);
      expect(output()).toContain(summary("1 skipped"));
    },
  );

  it("still records a review entry the owner merged by hand as resolved", () => {
    const built = make({
      entries: [entry({ path: P, action: "review", default: "skip" })],
      disk: { [P]: X },
    });
    expect(record(built)).toBe(0);
    expect(output()).toContain(summary("1 resolved"));
    expect(lockRecord(built.dir, P)).toEqual(installed(P, sha(T)));
  });
});

describe("runRecordUpdate: a project file the lock never listed, end to end", () => {
  const OWN = ".claude/rules/tests.md";
  const MANAGED = ".claude/rules/src.md";
  let root: string;
  let project: string;
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "record-update-own-"));
    project = join(root, "project");
    for (const key of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) {
      saved.set(key, process.env[key]);
    }
    process.env["GIT_CONFIG_GLOBAL"] = "/dev/null";
    process.env["GIT_CONFIG_NOSYSTEM"] = "1";
  });
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("ends with no record for it, and the managed rule still installed", () => {
    log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    bootstrapFresh(project);
    writeFileSync(join(project, OWN), "# my own test rules\n");
    writeFileSync(join(project, MANAGED), "# edited managed rule\n");
    changeLockFiles(project, (files) =>
      files.filter((file) => file.path !== OWN),
    );
    simulateOlder(project, TAKE, "older: true\n");
    expect(runUpdate({ targetDir: project }, updateDeps())).toBe(0);
    expect(planEntry(readPlan(project), OWN).action).toBe("keep");

    writeFileSync(join(project, OWN), "# my own test rules, edited again\n");
    expect(
      runRecordUpdate(
        { targetDir: project },
        { runningVersion: RUNNING, now: () => NOW },
      ),
    ).toBe(0);

    expect(lockRecord(project, OWN)).toBeUndefined();
    expect(lockRecord(project, MANAGED)).toMatchObject({
      source: "core",
      status: "installed",
    });
  });
});
