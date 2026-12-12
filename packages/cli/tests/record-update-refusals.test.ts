// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `runRecordUpdate`'s refusals: each is a `CliUsageError` raised before the
 * first write, so the project is byte-identical afterwards. Also the
 * second-run refusal and the round trip with the real `runUpdate`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCK_FILE } from "../src/lock.js";
import { runRecordUpdate } from "../src/record-update.js";
import { runUpdate } from "../src/update.js";
import { CliUsageError } from "../src/usage.js";
import { snapshotTree } from "./add-pack-fixtures.js";
import {
  LEDGER,
  NOW,
  RUN,
  UPDATE,
  build,
  editPlan,
  has,
  manifestOf,
  put,
  read,
  readLockOf,
  sha,
} from "./record-update-fixtures.js";
import type { Built, EntrySpec, Spec } from "./record-update-fixtures.js";
import {
  RUNNING,
  UPDATE_DIR,
  olderProject,
  planEntry,
  readPlan,
  updateDeps,
} from "./update-fixtures.js";
import type { UpdatePlan } from "./update-fixtures.js";

const T = "theirs\n";
const O = "ours\n";
const X = "other\n";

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

function attempt(
  built: Built,
  flags: { kept?: string[]; skipped?: string[] } = {},
  version = RUN,
): unknown {
  try {
    runRecordUpdate(
      { targetDir: built.dir, ...flags },
      { runningVersion: version, now: () => NOW },
    );
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Runs the command, expects a usage refusal, and the tree unchanged. */
function refused(
  built: Built,
  flags: { kept?: string[]; skipped?: string[] } = {},
  version = RUN,
): CliUsageError {
  const before = snapshotTree(built.dir);
  const thrown = attempt(built, flags, version);
  expect(thrown).toBeInstanceOf(CliUsageError);
  expect(snapshotTree(built.dir)).toEqual(before);
  return thrown as CliUsageError;
}

describe("runRecordUpdate refusals: the target and the directories", () => {
  it("refuses a target that does not exist", () => {
    const built = make();
    expect(() =>
      runRecordUpdate(
        { targetDir: join(built.dir, "missing") },
        { runningVersion: RUN },
      ),
    ).toThrowError(CliUsageError);
  });

  it("refuses a target that is a file", () => {
    const built = make();
    const file = join(built.dir, "file.txt");
    writeFileSync(file, "x");
    expect(() =>
      runRecordUpdate({ targetDir: file }, { runningVersion: RUN }),
    ).toThrowError(CliUsageError);
  });

  it("refuses a .groundwork that is a symlink", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    const real = `${built.dir}-real`;
    dirs.push(real);
    renameSync(join(built.dir, ".groundwork"), real);
    symlinkSync(real, join(built.dir, ".groundwork"));
    refused(built);
  });

  it("refuses a .groundwork/update that is a symlink", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    const real = `${built.dir}-staging`;
    dirs.push(real);
    renameSync(join(built.dir, UPDATE), real);
    symlinkSync(real, join(built.dir, UPDATE));
    refused(built);
  });

  it("refuses a .groundwork/base that is a symlink", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    const elsewhere = mkdtempSync(join(tmpdir(), "record-update-base-"));
    dirs.push(elsewhere);
    symlinkSync(elsewhere, join(built.dir, ".groundwork/base"));
    refused(built);
  });

  it("refuses a .groundwork/base that is a file", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    put(built.dir, ".groundwork/base", "not a directory");
    refused(built);
  });

  it("refuses a .groundwork/update that is a file", () => {
    const built = make();
    rmSync(join(built.dir, UPDATE), { recursive: true });
    put(built.dir, UPDATE, "not a directory");
    refused(built);
  });

  it("refuses a lock path that is a symlink", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    const lock = join(built.dir, LOCK_FILE);
    renameSync(lock, `${built.dir}-lock.json`);
    dirs.push(`${built.dir}-lock.json`);
    symlinkSync(`${built.dir}-lock.json`, lock);
    refused(built);
  });

  it("refuses a lock path that is a directory", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    unlinkSync(join(built.dir, LOCK_FILE));
    mkdirSync(join(built.dir, LOCK_FILE));
    refused(built);
  });

  it("refuses a ledger path that is a symlink", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    const target = `${built.dir}-ledger.json`;
    dirs.push(target);
    writeFileSync(target, "{}");
    symlinkSync(target, join(built.dir, LEDGER));
    refused(built);
  });

  it("refuses a ledger path that is a directory", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    mkdirSync(join(built.dir, LEDGER));
    refused(built);
  });
});

describe("runRecordUpdate refusals: the plan", () => {
  it("refuses a missing plan, saying to run --update first", () => {
    const built = make();
    unlinkSync(join(built.dir, UPDATE, "plan.json"));
    expect(refused(built).message).toContain("--update");
  });

  it("refuses a project with no staging at all", () => {
    const built = make();
    rmSync(join(built.dir, UPDATE), { recursive: true });
    expect(refused(built).message).toContain("--update");
  });

  it("refuses a plan that is not JSON, without chaining the SyntaxError", () => {
    const built = make();
    put(built.dir, `${UPDATE}/plan.json`, "{ not json");
    const thrown = refused(built);
    expect(thrown.cause).toBeUndefined();
  });

  it.each([
    ["a different kind", (p: Record<string, unknown>) => (p["kind"] = "other")],
    ["a missing kind", (p: Record<string, unknown>) => delete p["kind"]],
    [
      "schemaVersion 2",
      (p: Record<string, unknown>) => (p["schemaVersion"] = 2),
    ],
  ])("refuses a plan with %s", (_name, change) => {
    const built = make();
    editPlan(built.dir, (plan) => {
      change(plan);
    });
    refused(built);
  });

  it("refuses a plan from another CLI version, naming both and the command to run", () => {
    const built = make();
    const message = refused(built, {}, "100.0.0").message;
    expect(message).toContain("100.0.0");
    expect(message).toContain(RUN);
    expect(message).toContain(
      `npx @monte3l/groundwork@${RUN} . --record-update`,
    );
  });

  it("refuses a plan staged for another directory", () => {
    const built = make();
    editPlan(built.dir, (plan) => {
      plan["targetDir"] = `${built.dir}-elsewhere`;
    });
    refused(built);
  });

  it("accepts a plan whose targetDir is the real path of a symlinked target", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    const link = `${built.dir}-link`;
    symlinkSync(built.dir, link);
    dirs.push(link);
    expect(
      runRecordUpdate(
        { targetDir: link },
        { runningVersion: RUN, now: () => NOW },
      ),
    ).toBe(0);
    expect(has(built.dir, UPDATE)).toBe(false);
  });
});

describe("runRecordUpdate refusals: the lock and the staged files", () => {
  it("refuses a lock that changed since the plan was staged", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    put(built.dir, LOCK_FILE, `${read(built.dir, LOCK_FILE)} `);
    refused(built);
  });

  it("refuses a missing lock when the plan recorded one", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    unlinkSync(join(built.dir, LOCK_FILE));
    refused(built);
  });

  it("refuses an existing lock when the plan recorded none (null lockSha256)", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    editPlan(built.dir, (plan) => {
      (plan["base"] as Record<string, unknown>)["lockSha256"] = null;
    });
    refused(built);
  });

  it("accepts no lock when the plan recorded none", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    unlinkSync(join(built.dir, LOCK_FILE));
    editPlan(built.dir, (plan) => {
      (plan["base"] as Record<string, unknown>)["lockSha256"] = null;
    });
    expect(attempt(built)).toBeUndefined();
  });

  it("refuses a second --record-update of the same staging", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    const copy = mkdtempSync(join(tmpdir(), "record-update-staging-"));
    dirs.push(copy);
    cpSync(join(built.dir, UPDATE), copy, { recursive: true });
    expect(attempt(built)).toBeUndefined();
    // The staging is back (a restore, say): the lock it was staged against
    // is gone, so recording it again must refuse.
    cpSync(copy, join(built.dir, UPDATE), { recursive: true });
    refused(built);
  });

  it("tells a plain second run to stage with --update first", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    expect(attempt(built)).toBeUndefined();
    expect(refused(built).message).toContain("--update");
  });

  it("refuses a missing lock-next.json", () => {
    const built = make();
    unlinkSync(join(built.dir, UPDATE, "lock-next.json"));
    refused(built);
  });

  it("refuses a lock-next.json whose hash differs from the plan's", () => {
    const built = make();
    put(
      built.dir,
      `${UPDATE}/lock-next.json`,
      `${read(built.dir, `${UPDATE}/lock-next.json`)} `,
    );
    refused(built);
  });

  it("refuses a lock-next.json the plan does not list", () => {
    const built = make();
    editPlan(built.dir, (plan) => {
      const staged = plan["staged"] as { files: { staged: string }[] };
      staged.files = staged.files.filter((f) => f.staged !== "lock-next.json");
    });
    refused(built);
  });

  it("refuses a staged theirs file that is missing", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    unlinkSync(join(built.dir, UPDATE, "files/p.txt.staged"));
    refused(built);
  });

  it("refuses a staged theirs file whose hash differs from the plan's", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    put(built.dir, `${UPDATE}/files/p.txt.staged`, "tampered\n");
    refused(built);
  });

  it("refuses a staged theirs file the plan does not list", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    editPlan(built.dir, (plan) => {
      const staged = plan["staged"] as { files: { staged: string }[] };
      staged.files = staged.files.filter(
        (f) => f.staged !== "files/p.txt.staged",
      );
    });
    refused(built);
  });

  it("refuses a staged merged file the plan does not list, naming it", () => {
    const built = make({
      entries: [
        { path: "ci.yml", action: "merge", ours: O, theirs: T, merged: O },
      ],
      disk: { "ci.yml": O },
    });
    editPlan(built.dir, (plan) => {
      const staged = plan["staged"] as { files: { staged: string }[] };
      staged.files = staged.files.filter(
        (f) => f.staged !== "merged/ci.yml.staged",
      );
    });
    const lockBefore = read(built.dir, LOCK_FILE);
    // `refused` also proves the whole tree, staging included, is unchanged.
    const error = refused(built);
    expect(error.message).toContain(`${UPDATE}/merged/ci.yml.staged`);
    expect(error.message).toContain("not listed");
    expect(read(built.dir, LOCK_FILE)).toBe(lockBefore);
    expect(has(built.dir, `${UPDATE}/merged/ci.yml.staged`)).toBe(true);
  });

  const withPack = (): Built =>
    make({
      entries: [take()],
      disk: { "p.txt": T },
      packs: [{ name: "demo", outdated: true }],
      manifests: { demo: manifestOf("demo") },
      ledger: {
        schemaVersion: 1,
        packs: [{ name: "demo", files: [], wiring: {}, dropped: [] }],
      },
    });

  it("refuses a missing staged pack manifest", () => {
    const built = withPack();
    unlinkSync(join(built.dir, UPDATE, "packs/demo/pack.json.staged"));
    refused(built);
  });

  it("refuses a staged pack manifest whose hash differs from the plan's", () => {
    const built = withPack();
    put(built.dir, `${UPDATE}/packs/demo/pack.json.staged`, "{}\n");
    refused(built);
  });
});

describe("runRecordUpdate refusals: the ledger", () => {
  it.each([
    ["invalid JSON", "{ not json"],
    ["a non-object", "[]"],
    ["a wrong schemaVersion", JSON.stringify({ schemaVersion: 2, packs: [] })],
    ["a non-array packs", JSON.stringify({ schemaVersion: 1, packs: {} })],
  ])("refuses a ledger that is %s", (_name, text) => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    put(built.dir, LEDGER, text);
    const thrown = refused(built);
    expect(thrown.message).toContain("not a valid ledger");
  });
});

describe("runRecordUpdate refusals: --kept and --skipped paths", () => {
  const spec = (): Spec => ({
    entries: [
      take({ path: "p.txt" }),
      take({ path: "cur.txt", action: "current", theirs: O }),
    ],
    disk: { "p.txt": O, "cur.txt": O },
  });

  it("refuses a --kept path that is not in the plan", () => {
    const built = make(spec());
    expect(refused(built, { kept: ["nope.txt"] }).message).toContain(
      "nope.txt",
    );
  });

  it("refuses a --skipped path that is not in the plan", () => {
    const built = make(spec());
    expect(refused(built, { skipped: ["nope.txt"] }).message).toContain(
      "nope.txt",
    );
  });

  it("refuses a --kept path whose entry is current", () => {
    refused(make(spec()), { kept: ["cur.txt"] });
  });

  it("refuses a --skipped path whose entry is current", () => {
    refused(make(spec()), { skipped: ["cur.txt"] });
  });

  it("refuses a path given to both flags", () => {
    refused(make(spec()), { kept: ["p.txt"], skipped: ["p.txt"] });
  });
});

describe("runRecordUpdate refusals: a --kept file that is not as kept", () => {
  const rename = take({ path: "a.txt", action: "rename", renamedTo: "b.txt" });

  it("refuses --kept when the file changed from ours", () => {
    const built = make({ entries: [take()], disk: { "p.txt": X } });
    expect(refused(built, { kept: ["p.txt"] }).message).toContain("p.txt");
  });

  it("refuses --kept when the file holds theirs", () => {
    refused(make({ entries: [take()], disk: { "p.txt": T } }), {
      kept: ["p.txt"],
    });
  });

  it("refuses --kept when ours was absent and the file now exists", () => {
    const built = make({
      entries: [take({ action: "add", ours: null })],
      disk: { "p.txt": T },
    });
    refused(built, { kept: ["p.txt"] });
  });

  it("accepts --kept when ours was absent and the file is still absent", () => {
    const built = make({
      entries: [take({ action: "add", ours: null })],
      disk: {},
    });
    expect(attempt(built, { kept: ["p.txt"] })).toBeUndefined();
  });

  it("refuses --kept on a rename whose old path is still there", () => {
    refused(make({ entries: [rename], disk: { "a.txt": O, "b.txt": O } }), {
      kept: ["a.txt"],
    });
  });

  it("refuses --kept on a rename whose new path does not hold ours", () => {
    refused(make({ entries: [rename], disk: { "b.txt": X } }), {
      kept: ["a.txt"],
    });
  });

  it("accepts --kept on a rename whose old path is gone and new path holds ours", () => {
    const built = make({ entries: [rename], disk: { "b.txt": O } });
    expect(attempt(built, { kept: ["a.txt"] })).toBeUndefined();
  });
});

describe("runRecordUpdate refusals: a --skipped file that is not as skipped", () => {
  const rename = take({ path: "a.txt", action: "rename", renamedTo: "b.txt" });

  it("refuses --skipped when the file hashes to theirs", () => {
    const built = make({ entries: [take()], disk: { "p.txt": T } });
    expect(refused(built, { skipped: ["p.txt"] }).message).toContain("p.txt");
  });

  it("accepts --skipped when the file holds other content", () => {
    const built = make({ entries: [take()], disk: { "p.txt": X } });
    expect(attempt(built, { skipped: ["p.txt"] })).toBeUndefined();
  });

  it("refuses --skipped on a rename whose old path is gone", () => {
    refused(make({ entries: [rename], disk: { "b.txt": T } }), {
      skipped: ["a.txt"],
    });
  });

  it("refuses --skipped on a rename whose new path exists", () => {
    refused(make({ entries: [rename], disk: { "a.txt": O, "b.txt": O } }), {
      skipped: ["a.txt"],
    });
  });

  it("accepts --skipped on a rename whose old path is present and new path absent", () => {
    const built = make({ entries: [rename], disk: { "a.txt": O } });
    expect(attempt(built, { skipped: ["a.txt"] })).toBeUndefined();
  });
});

describe("runRecordUpdate refusals: an ambiguous rename with no flag", () => {
  const rename = take({ path: "a.txt", action: "rename", renamedTo: "b.txt" });

  it("refuses when both the old and the new path are present", () => {
    refused(make({ entries: [rename], disk: { "a.txt": O, "b.txt": T } }));
  });

  it("refuses when both are absent", () => {
    refused(make({ entries: [rename], disk: {} }));
  });
});

describe("runRecordUpdate refusals: conflict markers in a recorded file", () => {
  const markers = (body: string): string => `before\n${body}\nafter\n`;

  it.each([
    [
      "an ours marker",
      markers("<<<<<<< ours\nmine\n=======\ntheirs\n>>>>>>> theirs"),
    ],
    ["a theirs marker alone", markers(">>>>>>> theirs")],
    ["an opening marker alone", markers("<<<<<<< HEAD")],
    [
      "a diff3 block",
      markers("<<<<<<< a\nx\n||||||| base\ny\n=======\nz\n>>>>>>> b"),
    ],
  ])(
    "refuses an applied-or-resolved file holding %s, naming the path",
    (_n, text) => {
      const built = make({
        entries: [take({ path: "dir/m.txt", action: "merge" })],
        disk: { "dir/m.txt": text },
      });
      expect(refused(built).message).toContain("dir/m.txt");
    },
  );

  it("refuses an applied file (holds theirs) that carries a marker line", () => {
    const text = markers("<<<<<<< x");
    const built = make({
      entries: [take({ theirs: text })],
      disk: { "p.txt": text },
    });
    expect(refused(built).message).toContain("p.txt");
  });

  it("refuses a resolved rename whose new path holds markers", () => {
    const built = make({
      entries: [take({ path: "a.txt", action: "rename", renamedTo: "b.txt" })],
      disk: { "b.txt": markers("<<<<<<< x") },
    });
    expect(refused(built).message).toContain("b.txt");
  });

  it("allows a lone ======= line (a setext heading, say)", () => {
    const built = make({
      entries: [take({ action: "merge" })],
      disk: { "p.txt": "Title\n=======\ntext\n" },
    });
    expect(attempt(built)).toBeUndefined();
  });

  it("allows a marker-like text that is not at the start of a line", () => {
    const built = make({
      entries: [take({ action: "merge" })],
      disk: { "p.txt": "x <<<<<<< y\n  >>>>>>> z\n" },
    });
    expect(attempt(built)).toBeUndefined();
  });

  it("does not check a binary file (NUL in the first 8000 bytes)", () => {
    const text = `\0\n<<<<<<< x\n`;
    const built = make({
      entries: [take({ action: "merge" })],
      disk: { "p.txt": text },
    });
    expect(attempt(built)).toBeUndefined();
  });

  it("does not check a file the outcome records as skipped or kept", () => {
    const text = markers("<<<<<<< mine");
    const built = make({
      entries: [
        take({ path: "s.txt", ours: text }),
        take({ path: "k.txt", ours: text }),
      ],
      disk: { "s.txt": text, "k.txt": text },
    });
    expect(attempt(built, { kept: ["k.txt"] })).toBeUndefined();
  });
});

describe("runRecordUpdate: the round trip with runUpdate", () => {
  let root: string;
  let project: string;
  let pristine: string;
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "record-update-roundtrip-"));
    project = join(root, "project");
    pristine = join(root, "pristine");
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

  /** Applies groundwork's copy of every entry that has one, as the skill's "theirs" policy does. */
  function applyTheirs(plan: UpdatePlan): string[] {
    const applied: string[] = [];
    for (const entry of plan.files) {
      const gone = entry.action === "delete" || !entry.staged.theirs;
      if (entry.action === "current" || entry.action === "keep") continue;
      if (entry.action === "skip") continue;
      if (gone && entry.action === "delete") {
        rmSync(join(project, entry.path), { force: true });
        continue;
      }
      if (entry.staged.theirs === undefined) continue;
      const bytes = readFileSync(
        join(project, UPDATE_DIR, entry.staged.theirs),
      );
      mkdirSync(join(project, entry.path, ".."), { recursive: true });
      writeFileSync(join(project, entry.path), bytes);
      applied.push(entry.path);
    }
    return applied;
  }

  it("a second runUpdate finds every applied file current (or already up to date)", () => {
    olderProject(project, pristine);
    runUpdate({ targetDir: project }, updateDeps());
    const plan = readPlan(project);
    const applied = applyTheirs(plan);
    expect(applied.length).toBeGreaterThan(3);

    expect(
      runRecordUpdate(
        { targetDir: project },
        { runningVersion: RUNNING, now: () => NOW },
      ),
    ).toBe(0);
    expect(has(project, UPDATE_DIR)).toBe(false);
    const lock = readLockOf(project);
    for (const path of applied) {
      const record = lock.files.find((f) => f.path === path);
      expect(record?.status).toBe("installed");
      expect(record?.baseSha256).toBe(
        sha(readFileSync(join(project, path), "utf8")),
      );
    }

    const logged = vi.mocked(console.log);
    logged.mockClear();
    runUpdate({ targetDir: project }, updateDeps());
    const text = logged.mock.calls
      .map((c) => c.map(String).join(" "))
      .join("\n");
    if (has(project, UPDATE_DIR)) {
      const again = readPlan(project);
      for (const path of applied) {
        expect(planEntry(again, path).action).toBe("current");
      }
    } else {
      expect(text).toContain("already up to date");
    }
  });
});
