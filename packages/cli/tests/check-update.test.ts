// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `runCheckUpdate(options, deps?)`: exit code, report and read-only
 * guarantee, with the template history and running version injected.
 * `options` is `{ targetDir, baseVersion? }`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { runCheckUpdate } from "../src/check-update.js";
import { classifyProject } from "../src/update-classify.js";
import { buildTheirsTree } from "../src/theirs-tree.js";
import { CliUsageError } from "../src/usage.js";
import { restoreDotfilePath } from "../src/assets.js";
import { templatesCoreDir } from "../src/main.js";
import { buildLock, LOCK_FILE, serializeLock } from "../src/lock.js";
import type { TemplateHistory } from "../src/template-history.js";
import {
  bootstrapInto as bootstrapBare,
  snapshotTree,
} from "./add-pack-fixtures.js";
import { readCustomizeSkillPayload } from "../src/plugin.js";
import { loadPack, packsRootDir, serializePackManifest } from "../src/packs.js";
import {
  LEDGER_PATH,
  inspectPackInstallations,
  templateFileHashes,
} from "../src/pack-installation.js";
import { sha, writeTree } from "./update-base-fixtures.js";
import {
  RUNNING,
  registeredPackProject,
  updateDeps,
} from "./update-fixtures.js";
import {
  bootstrapFresh,
  readLockOrThrow,
  simulateOlder,
} from "./update-classify-fixtures.js";

let root: string;
let project: string;
let log: MockInstance<typeof console.log>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-update-"));
  project = join(root, "project");
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** A real bootstrap: baseline, packs and a 1.x project copy of the `/customize` skill payload. */
function bootstrapInto(dir: string, packs: string[] = []): void {
  bootstrapBare(dir, packs);
  for (const file of readCustomizeSkillPayload()) {
    const full = join(dir, ".claude", "skills", "customize", file.name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, file.bytes);
  }
}

/** Every line printed through console.log, joined. */
function output(): string {
  return log.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
}

/** The output with wrapped note continuation lines (four-space indent) rejoined. */
function flatOutput(): string {
  return output().replaceAll(/\n {4}(?=\S)/g, " ");
}

/** The raw-bytes hashes of the running CLI's `templates/core`, by project path. */
function currentCoreHashes(): Record<string, string> {
  const base = templatesCoreDir();
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const rel = relative(base, full).split("\\").join("/");
        out[restoreDotfilePath(rel)] = sha(readFileSync(full, "utf8"));
      }
    }
  };
  walk(base);
  return out;
}

function historyWith(
  core: Record<string, string>,
  version = "1.0.0",
): { history: TemplateHistory } {
  return {
    history: {
      schemaVersion: 1,
      versions: { [version]: { core, packs: {} } },
      blobs: {},
    },
  };
}

function lockText(baseVersion: string): string {
  return serializeLock(
    buildLock({
      baseVersion,
      origin: "fresh",
      tokens: { PROJECT_NAME: "acme" },
      via: "fresh",
      updatedAt: "2026-01-01T00:00:00.000Z",
      skip: [],
      files: [],
    }),
  );
}

describe("runCheckUpdate", () => {
  it("exits 0 with 'Up to date: base X (from source), CLI Y' when the base equals the running version", () => {
    bootstrapInto(project);
    const before = snapshotTree(project);
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.1.0" },
      { history: historyWith({}, "1.1.0"), runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output()).toContain(
      "Up to date: base 1.1.0 (from --base-version), CLI 1.1.0",
    );
    expect(snapshotTree(project)).toEqual(before);
  });

  it("exits 0 without comparing when the base is newer than the running version", () => {
    bootstrapInto(project);
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.1.0" },
      { history: historyWith({}, "1.1.0"), runningVersion: "1.0.0" },
    );
    expect(code).toBe(0);
    expect(output()).toContain(
      "Up to date: base 1.1.0 (from --base-version), CLI 1.0.0",
    );
  });

  it("exits 0 and prints 'up to date' when an older base recorded identical templates", () => {
    bootstrapInto(project);
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(currentCoreHashes()), runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output().split("\n")[0]).toBe(
      "Up to date: base 1.0.0 (from --base-version), CLI 1.1.0",
    );
    expect(output()).not.toContain("Update available");
  });

  it("exits 0 and counts no skill file as added when the project has no /customize copy: the plugin owns the skill", () => {
    bootstrapInto(project);
    rmSync(join(project, ".claude", "skills", "customize"), {
      recursive: true,
      force: true,
    });
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(currentCoreHashes()), runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output()).not.toContain("Update available:");
    expect(output()).not.toContain("  new (10)");
    expect(output()).not.toContain(".claude/skills/customize");
  });

  it("keeps a project's own 1.x /customize copy in the preview (unconfirmed plugin): nothing is listed as removed", () => {
    bootstrapInto(project);
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(currentCoreHashes()), runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output()).not.toMatch(/removed \(\d+\)/);
  });

  it("exits 3 with the counts and 'Update available' for a seeded difference", () => {
    bootstrapInto(project);
    writeTree(project, { "only-in-base.txt": "x" });
    const before = snapshotTree(project);
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      {
        history: historyWith({
          ...currentCoreHashes(),
          "only-in-base.txt": sha("x"),
          "package.json": sha("an older package.json"),
        }),
        runningVersion: "1.1.0",
      },
    );
    expect(code).toBe(3);
    const text = output();
    expect(text.split("\n")[0]).toBe(
      "Update available: 1.0.0 -> 1.1.0 (base from --base-version)",
    );
    expect(text).toContain("Upstream changes");
    expect(text).toContain("  core: 1 changed, 0 added, 1 removed");
    expect(snapshotTree(project)).toEqual(before);
  });

  it("takes the base from the lock and reports its source", () => {
    bootstrapInto(project);
    writeTree(project, { [LOCK_FILE]: lockText("1.0.0") });
    const code = runCheckUpdate(
      { targetDir: project },
      {
        history: historyWith({
          ...currentCoreHashes(),
          "package.json": sha("older"),
        }),
        runningVersion: "1.1.0",
      },
    );
    // The project already holds the CLI's package.json, so an update would
    // change nothing: upstream differs, yet the verdict is up to date.
    expect(code).toBe(0);
    expect(output().split("\n")[0]).toBe(
      "Up to date: 1 file(s) changed upstream, but your project already matches or keeps them (base 1.0.0, CLI 1.1.0)",
    );
  });

  it("lets --base-version override the lock", () => {
    bootstrapInto(project);
    writeTree(project, { [LOCK_FILE]: lockText("1.0.0") });
    const history: TemplateHistory = {
      schemaVersion: 1,
      versions: {
        "1.0.0": { core: {}, packs: {} },
        "1.0.5": { core: currentCoreHashes(), packs: {} },
      },
      blobs: {},
    };
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.5" },
      { history: { history }, runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output().split("\n")[0]).toBe(
      "Up to date: base 1.0.5 (from --base-version), CLI 1.1.0",
    );
  });

  it("prints a 'note:' line for a ledger pack the history cannot compare", () => {
    bootstrapInto(project, ["quality"]);
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(currentCoreHashes()), runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    const notes = output()
      .split("\n")
      .filter((line) => line.startsWith("  ! "));
    expect(output()).toContain("\nNotes\n");
    expect(notes.some((line) => line.includes("quality"))).toBe(true);
    expect(output()).not.toContain("note: ");
    expect(output()).not.toContain("outdated: quality");
    // A skipped comparison is never reported as a bare "up to date".
    expect(output().split("\n")[0]).toMatch(
      /^Up to date, but \d+ comparison\(s\) were skipped -- see Notes \(base .*, CLI .*\)$/,
    );
  });
});

describe("runCheckUpdate refusals", () => {
  const deps = (): {
    history: { history: TemplateHistory };
    runningVersion: string;
  } => ({
    history: historyWith(currentCoreHashes(), "1.0.0"),
    runningVersion: "1.1.0",
  });

  it("refuses a target that does not exist, creating nothing", () => {
    const missing = join(root, "missing");
    expect(() => runCheckUpdate({ targetDir: missing }, deps())).toThrowError(
      CliUsageError,
    );
    expect(existsSync(missing)).toBe(false);
  });

  it("refuses a target that is a file", () => {
    writeTree(root, { "file.txt": "x" });
    expect(() =>
      runCheckUpdate({ targetDir: join(root, "file.txt") }, deps()),
    ).toThrowError(CliUsageError);
  });

  it("refuses an interrupted adopt and advises re-running adopt", () => {
    writeTree(project, { ".groundwork/adoption-report.md": "partial" });
    const before = snapshotTree(project);
    expect(() =>
      runCheckUpdate({ targetDir: project, baseVersion: "1.0.0" }, deps()),
    ).toThrowError(/adopt/);
    expect(snapshotTree(project)).toEqual(before);
  });

  it("works in a clone of an adopted project (adopt lock, adoption report, no inventory)", () => {
    bootstrapFresh(project);
    const lock = readLockOrThrow(project);
    writeFileSync(
      join(project, LOCK_FILE),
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
    rmSync(join(project, ".groundwork/inventory.json"), { force: true });
    writeTree(project, { ".groundwork/adoption-report.md": "report" });
    const code = runCheckUpdate(
      { targetDir: project },
      {
        history: historyWith(currentCoreHashes(), lock.baseVersion),
        runningVersion: "99.0.0",
      },
    );
    expect(code).toBe(0);
  });

  it("refuses an unknown-origin project with no lock", () => {
    writeTree(project, { "readme.txt": "hello" });
    const before = snapshotTree(project);
    expect(() =>
      runCheckUpdate({ targetDir: project, baseVersion: "1.0.0" }, deps()),
    ).toThrowError(CliUsageError);
    expect(snapshotTree(project)).toEqual(before);
  });

  it("refuses when no base can be resolved, asking for --base-version", () => {
    bootstrapInto(project);
    // The recorded release shares no file with the project: inference fails.
    const before = snapshotTree(project);
    expect(() =>
      runCheckUpdate(
        { targetDir: project },
        {
          history: historyWith({ "nothing.txt": sha("x") }),
          runningVersion: "1.1.0",
          // No live templates either, so the running version cannot match.
          coreDir: join(root, "no-core"),
        },
      ),
    ).toThrowError(/--base-version <x\.y\.z>/);
    expect(snapshotTree(project)).toEqual(before);
  });

  it("refuses a lock newer than the CLI and names the newer npx", () => {
    bootstrapInto(project);
    writeTree(project, { [LOCK_FILE]: lockText("2.0.0") });
    const before = snapshotTree(project);
    expect(() =>
      runCheckUpdate(
        { targetDir: project },
        { history: historyWith({}, "2.0.0"), runningVersion: "1.1.0" },
      ),
    ).toThrowError(/npx @monte3l\/groundwork@2\.0\.0/);
    expect(snapshotTree(project)).toEqual(before);
  });

  it("refuses an invalid lock", () => {
    bootstrapInto(project);
    writeTree(project, { [LOCK_FILE]: "{ not json" });
    expect(() => runCheckUpdate({ targetDir: project }, deps())).toThrowError(
      CliUsageError,
    );
  });

  it("never mentions --update in a refusal", () => {
    writeTree(project, { "readme.txt": "hello" });
    let message = "";
    try {
      runCheckUpdate({ targetDir: project }, deps());
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("--update");
  });
});

/** A history entry for the real `quality` pack as the running CLI ships it, optionally altered. */
function qualityRecord(
  alter: { manifest?: string; files?: Record<string, string> } = {},
): {
  versionEntry: TemplateHistory["versions"][string];
  blobs: Record<string, string>;
} {
  const pack = loadPack("quality", packsRootDir());
  const text = serializePackManifest(pack.manifest);
  if (text === undefined) throw new Error("manifest is not JSON");
  const manifestText = alter.manifest ?? text;
  return {
    versionEntry: {
      core: {},
      packs: {
        quality: {
          manifest: sha(manifestText),
          files: alter.files ?? templateFileHashes(pack.filesDir),
        },
      },
    },
    blobs: { [sha(manifestText)]: manifestText },
  };
}

function ledgerText(cliVersion: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    packs: [{ name: "quality", cliVersion }],
  });
}

describe("runCheckUpdate: the running version is not in the history", () => {
  it("reports up to date for a lock whose baseVersion is the running version (source shown)", () => {
    bootstrapInto(project);
    writeTree(project, { [LOCK_FILE]: lockText("1.1.0") });
    const code = runCheckUpdate(
      { targetDir: project },
      { history: historyWith({}, "1.0.0"), runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output()).toContain(
      "Up to date: base 1.1.0 (from .groundwork/groundwork.lock.json), CLI 1.1.0",
    );
  });

  it("infers the running version when the live templates match the project best", () => {
    bootstrapInto(project);
    const code = runCheckUpdate(
      { targetDir: project },
      {
        history: historyWith({ "nothing.txt": sha("x") }, "1.0.0"),
        runningVersion: "1.1.0",
      },
    );
    expect(code).toBe(0);
    expect(output()).toContain(
      "Up to date: base 1.1.0 (inferred from your files), CLI 1.1.0",
    );
  });
});

describe("runCheckUpdate: ledger packs under the up-to-date shortcut", () => {
  function setup(alter?: Parameters<typeof qualityRecord>[0]): {
    history: { history: TemplateHistory };
  } {
    bootstrapInto(project, ["quality"]);
    writeTree(project, {
      [LOCK_FILE]: lockText("1.1.0"),
      [LEDGER_PATH]: ledgerText("1.0.0"),
    });
    const { versionEntry, blobs } = qualityRecord(alter);
    return {
      history: {
        history: {
          schemaVersion: 1,
          versions: { "1.0.0": versionEntry },
          blobs,
        },
      },
    };
  }

  it("still compares a ledger pack at its own cliVersion: exit 3 with the pack line", () => {
    const { history } = setup({ files: { "gone/upstream.txt": sha("x") } });
    const code = runCheckUpdate(
      { targetDir: project },
      { history, runningVersion: "1.1.0" },
    );
    expect(code).toBe(3);
    expect(output()).toMatch(/pack "quality": /);
    expect(output()).toContain("Update available:");
  });

  it("prints ', manifest changed' on the pack line when the manifest hash differs", () => {
    const { history } = setup({
      manifest: `${JSON.stringify({ different: true }, null, 2)}\n`,
    });
    const code = runCheckUpdate(
      { targetDir: project },
      { history, runningVersion: "1.1.0" },
    );
    expect(code).toBe(3);
    expect(output()).toMatch(/pack "quality": .*, manifest changed/);
  });

  it("reports plain up to date (source shown) when the pack matches too", () => {
    const { history } = setup();
    const code = runCheckUpdate(
      { targetDir: project },
      { history, runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output()).toContain(
      "Up to date: base 1.1.0 (from .groundwork/groundwork.lock.json), CLI 1.1.0",
    );
    expect(output()).not.toContain("Update available");
  });
});

describe("runCheckUpdate: a damaged ledger pack is compared like an installed one", () => {
  function damaged(alter?: Parameters<typeof qualityRecord>[0]): {
    history: { history: TemplateHistory };
  } {
    bootstrapInto(project, ["quality"]);
    writeTree(project, {
      [LOCK_FILE]: lockText("1.1.0"),
      [LEDGER_PATH]: ledgerText("1.0.0"),
    });
    rmSync(join(project, "bin/check-file-budget.mjs"));
    const { versionEntry, blobs } = qualityRecord(alter);
    return {
      history: {
        history: {
          schemaVersion: 1,
          versions: { "1.0.0": versionEntry },
          blobs,
        },
      },
    };
  }

  it("does not make an update available on its own: exit 0, plain up to date, no note", () => {
    const { history } = damaged();
    const code = runCheckUpdate(
      { targetDir: project },
      { history, runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(output()).toContain("Up to date:");
    expect(output()).not.toContain("Update available");
    expect(output()).not.toContain("note:");
  });

  it("still compares the pack: an upstream difference gives exit 3 with the pack line", () => {
    const { history } = damaged({ files: { "gone/upstream.txt": sha("x") } });
    const code = runCheckUpdate(
      { targetDir: project },
      { history, runningVersion: "1.1.0" },
    );
    expect(code).toBe(3);
    expect(output()).toMatch(/pack "quality": /);
  });
});

describe("runCheckUpdate: honest verdicts and notes", () => {
  it("reports 'Up to date, but N comparison(s) were skipped' with exit 0 for a pack the history cannot compare", () => {
    bootstrapInto(project, ["quality"]);
    writeTree(project, { [LEDGER_PATH]: ledgerText("0.5.0") });
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(currentCoreHashes()), runningVersion: "1.1.0" },
    );
    expect(code).toBe(0);
    expect(flatOutput()).toMatch(/ {2}! .*quality/);
    expect(output().split("\n")[0]).toMatch(
      /^Up to date, but \d+ comparison\(s\) were skipped -- see Notes \(base .*, CLI .*\)$/,
    );
  });

  it("keeps 'Update available' and exit 3 when a comparison was skipped but a change exists", () => {
    bootstrapInto(project, ["quality"]);
    writeTree(project, {
      [LEDGER_PATH]: ledgerText("0.5.0"),
      "only-in-base.txt": "x",
    });
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      {
        history: historyWith({
          ...currentCoreHashes(),
          "only-in-base.txt": sha("x"),
        }),
        runningVersion: "1.1.0",
      },
    );
    expect(code).toBe(3);
    expect(output()).toContain("Update available:");
  });

  it("notes a pack installed by file evidence but missing from the ledger", () => {
    bootstrapInto(project, ["quality"]);
    runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(currentCoreHashes()), runningVersion: "1.1.0" },
    );
    expect(flatOutput()).toMatch(
      / {2}! pack "quality" looks \w+, but .*installed-packs\.json does not list it -- not compared/,
    );
  });

  it("groups repeated notes into one counted line each and keeps the skipped count", () => {
    bootstrapInto(project, ["quality", "github"]);
    const missing = Array.from(
      { length: 6 },
      (_, i) => `src/file${String(i + 1)}.ts`,
    );
    const code = runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      {
        history: historyWith(currentCoreHashes()),
        runningVersion: "1.1.0",
        classify: (input) => ({
          ...classifyProject(input),
          notes: missing.map((path) => ({
            kind: "base-hash-only" as const,
            subject: path,
            text: `${path} is missing, though the lock records a base for ${path} -- only the lock's hash is used`,
          })),
        }),
      },
    );
    expect(code).toBe(0);
    const flat = flatOutput();
    const entries = flat.split("\n").filter((line) => line.startsWith("  ! "));
    const sixFiles =
      "  ! 6 files have no usable saved copy of their base, so they are compared by hash only: src/file1.ts, src/file2.ts, src/file3.ts, src/file4.ts, src/file5.ts (+1 more). Add --fetch-base to download release 1.0.0 and merge the files it covers properly.";
    const packsRe =
      /^ {2}! 2 packs have files in the project but no entry in \.groundwork\/installed-packs\.json, so they were not compared: [\w-]+ \(\w+\), [\w-]+ \(\w+\)\.$/;
    expect(entries).toContain(sixFiles);
    const packsIndex = entries.findIndex((line) => packsRe.test(line));
    expect(packsIndex).toBeGreaterThanOrEqual(0);
    expect(packsIndex).toBeLessThan(entries.indexOf(sixFiles));
    const notesAt = flat.indexOf("\nNotes\n");
    expect(notesAt).toBeGreaterThanOrEqual(0);
    expect(flat.indexOf(sixFiles)).toBeGreaterThan(notesAt);
    expect(flat).not.toContain("note: ");
    expect(output().split("\n")[0]).toMatch(
      /^Up to date, but 8 comparison\(s\) were skipped -- see Notes /,
    );
  });

  it("prints the inspection notes and flags an undetermined unledgered pack as not classified", () => {
    bootstrapInto(project);
    writeTree(project, { ".claude/settings.json": "{ broken" });
    const expected = inspectPackInstallations(project, undefined, {
      history: historyWith(currentCoreHashes()),
      runningVersion: "1.1.0",
    });
    expect(expected.undetermined.length).toBeGreaterThan(0);
    runCheckUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(currentCoreHashes()), runningVersion: "1.1.0" },
    );
    const lines = flatOutput().split("\n");
    for (const note of expected.undetermined) {
      expect(lines.filter((line) => line === `  ! ${note}`)).toHaveLength(1);
    }
    expect(flatOutput()).toMatch(/could not be classified/);
  });

  it("notes the tie and takes the oldest release when inference is ambiguous", () => {
    bootstrapInto(project);
    const core = currentCoreHashes();
    const history: TemplateHistory = {
      schemaVersion: 1,
      versions: {
        "1.0.0": { core, packs: {} },
        "1.0.5": { core, packs: {} },
      },
      blobs: {},
    };
    runCheckUpdate(
      { targetDir: project },
      { history: { history }, runningVersion: "1.1.0" },
    );
    expect(output().split("\n")[0]).toBe(
      "Up to date: base 1.0.0 (inferred from your files), CLI 1.1.0",
    );
    expect(flatOutput()).toMatch(/ {2}! .*tie/i);
  });
});

describe("runCheckUpdate: damaged inputs", () => {
  it("throws a plain Error (not a usage error) when the shipped history cannot be loaded", () => {
    bootstrapInto(project);
    let thrown: unknown;
    try {
      runCheckUpdate(
        { targetDir: project, baseVersion: "1.0.0" },
        {
          history: { note: "history file is missing" },
          runningVersion: "1.1.0",
        },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(CliUsageError);
    expect((thrown as Error).message).toMatch(/damaged/);
    expect((thrown as Error).message).toContain("history file is missing");
  });

  it("refuses a target that cannot be stat'ed (symlink loop) with the cause chained", () => {
    mkdirSync(root, { recursive: true });
    const a = join(root, "loop-a");
    const b = join(root, "loop-b");
    symlinkSync(b, a);
    symlinkSync(a, b);
    let thrown: unknown;
    try {
      runCheckUpdate(
        { targetDir: a },
        { history: historyWith({}), runningVersion: "1.1.0" },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as CliUsageError).message).toContain("could not be checked");
    expect((thrown as CliUsageError).cause).toBeInstanceOf(Error);
  });

  it("compares against an explicit empty coreDir (fixture path) without throwing", () => {
    bootstrapInto(project);
    expect(() =>
      runCheckUpdate(
        { targetDir: project, baseVersion: "1.0.0" },
        {
          history: historyWith({}),
          runningVersion: "1.1.0",
          coreDir: join(root, "no-core"),
        },
      ),
    ).not.toThrow();
  });
});

describe.skipIf(process.platform === "win32")(
  "runCheckUpdate: 'What an update would do' preview",
  () => {
    let scratch: string;
    beforeEach(() => {
      scratch = mkdtempSync(join(tmpdir(), "check-update-tmp-"));
      // os.tmpdir() reads TMPDIR: the theirs tree lands in a private dir.
      vi.stubEnv("TMPDIR", scratch);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(scratch, { recursive: true, force: true });
    });

    const theirsLeftovers = (): string[] =>
      readdirSync(scratch).filter((name) => name.startsWith("m3l-theirs-"));

    /** A project installed from an older release with two changed files. */
    function olderProject(): { history: { history: TemplateHistory } } {
      bootstrapFresh(project);
      simulateOlder(project, "lefthook.yml", "older: true\n");
      simulateOlder(
        project,
        "eslint.config.js",
        "export default [];\n",
        "export default [];\n// mine\n",
      );
      return {
        history: historyWith({
          ...currentCoreHashes(),
          "lefthook.yml": sha("older: true\n"),
          "eslint.config.js": sha("export default [];\n"),
        }),
      };
    }

    it("lists the changed files under 'What an update would do', after 'Upstream changes' and before Notes", () => {
      const { history } = olderProject();
      const code = runCheckUpdate(
        { targetDir: project },
        { history, runningVersion: "99.0.0" },
      );
      expect(code).toBe(3);
      const lines = output().split("\n");
      const heading = lines.indexOf("What an update would do to your files");
      expect(heading).toBeGreaterThan(lines.indexOf("Upstream changes"));
      expect(lines.slice(heading + 1, heading + 5)).toEqual([
        "  update cleanly (1)",
        "    lefthook.yml",
        "  need a merge (1)",
        "    eslint.config.js",
      ]);
      expect(theirsLeftovers()).toEqual([]);
    });

    it("leaves the project tree byte-identical", () => {
      const { history } = olderProject();
      const before = snapshotTree(project);
      runCheckUpdate(
        { targetDir: project },
        { history, runningVersion: "99.0.0" },
      );
      expect(snapshotTree(project)).toEqual(before);
    });

    it("recovers a deleted base snapshot of a tokenized file from the template history: a merge, with no hash-only note", () => {
      bootstrapFresh(project);
      const blob = "export default [];\n// older for __PROJECT_NAME__\n";
      const emitted = "export default [];\n// older for acme\n";
      simulateOlder(
        project,
        "eslint.config.js",
        emitted,
        `${emitted}// mine\n`,
      );
      rmSync(join(project, ".groundwork", "base", "eslint.config.js.base"));
      const base = historyWith({
        ...currentCoreHashes(),
        "eslint.config.js": sha(blob),
      }).history;
      const history = { ...base, blobs: { [sha(blob)]: blob } };
      const code = runCheckUpdate(
        { targetDir: project },
        { history: { history }, runningVersion: "99.0.0" },
      );
      expect(code).toBe(3);
      const lines = output().split("\n");
      const heading = lines.indexOf("What an update would do to your files");
      expect(lines.slice(heading + 1)).toContain("  need a merge (1)");
      expect(lines.slice(heading + 1)).toContain("    eslint.config.js");
      expect(flatOutput()).not.toContain("compared by hash only");
      expect(flatOutput()).not.toContain("eslint.config.js is missing");
    });

    it("a corrupt snapshot that history recovers leaves no base note and no --fetch-base in Next or the JSON command", () => {
      bootstrapFresh(project);
      const blob = "export default [];\n// older for __PROJECT_NAME__\n";
      const emitted = "export default [];\n// older for acme\n";
      simulateOlder(
        project,
        "eslint.config.js",
        emitted,
        `${emitted}// mine\n`,
      );
      writeFileSync(
        join(project, ".groundwork", "base", "eslint.config.js.base"),
        "corrupt\n",
      );
      const base = historyWith({
        ...currentCoreHashes(),
        "eslint.config.js": sha(blob),
      }).history;
      const history = { ...base, blobs: { [sha(blob)]: blob } };
      const deps = { history: { history }, runningVersion: "99.0.0" };
      const code = runCheckUpdate({ targetDir: project }, deps);
      expect(code).toBe(3);
      const text = flatOutput();
      expect(text).not.toContain("compared by hash only");
      expect(text).not.toContain("does not match the lock");
      expect(text).toContain("need a merge (1)");
      const next = output().split("\n");
      const command = next[next.indexOf("Next") + 1];
      expect(command).toContain("--update");
      expect(command).not.toContain("--fetch-base");

      log.mockClear();
      runCheckUpdate({ targetDir: project, json: true }, deps);
      const json = JSON.parse(output()) as {
        next?: { command?: string };
        notes?: unknown[];
      };
      expect(json.next?.command).toContain("--update");
      expect(json.next?.command).not.toContain("--fetch-base");
      expect(json.notes ?? []).toEqual([]);
    });

    it("omits the file section when nothing would change locally, and reports up to date with exit 0", () => {
      bootstrapFresh(project);
      const base = readLockOrThrow(project).baseVersion;
      const code = runCheckUpdate(
        { targetDir: project },
        {
          history: historyWith(
            { ...currentCoreHashes(), "lefthook.yml": sha("older") },
            base,
          ),
          runningVersion: "99.0.0",
        },
      );
      // Upstream changed lefthook.yml, but the project already holds the
      // CLI's copy: the preview ran and found nothing actionable.
      expect(code).toBe(0);
      expect(output()).not.toContain("What an update would do");
      expect(output()).not.toContain("Update available");
      expect(output().split("\n")).toContain(
        "  core: 1 changed, 0 added, 0 removed",
      );
      expect(output().split("\n")[0]).toBe(
        `Up to date: 1 file(s) changed upstream, but your project already matches or keeps them (base ${base}, CLI 99.0.0)`,
      );
      expect(theirsLeftovers()).toEqual([]);
    });

    it("omits the file section and builds no tree when the base is not older than the CLI", () => {
      bootstrapFresh(project);
      const base = readLockOrThrow(project).baseVersion;
      const code = runCheckUpdate(
        { targetDir: project },
        {
          history: historyWith(currentCoreHashes(), base),
          runningVersion: base,
        },
      );
      expect(code).toBe(0);
      expect(output()).not.toContain("What an update would do");
    });

    it("cleans the temp tree even when printing throws", () => {
      const { history } = olderProject();
      log.mockImplementation(() => {
        throw new Error("stdout closed");
      });
      expect(() =>
        runCheckUpdate(
          { targetDir: project },
          { history, runningVersion: "99.0.0" },
        ),
      ).toThrow("stdout closed");
      expect(theirsLeftovers()).toEqual([]);
    });

    /** The verdict: the first line printed. */
    const lastLine = (): string => output().split("\n")[0] ?? "";
    const SKIPPED =
      /^Up to date, but [1-9]\d* comparison\(s\) were skipped -- see Notes \(base /;

    /** A project whose base is older than the CLI but whose templates are unchanged. */
    function unchangedProject(): { history: { history: TemplateHistory } } {
      bootstrapFresh(project);
      return {
        history: historyWith(
          currentCoreHashes(),
          readLockOrThrow(project).baseVersion,
        ),
      };
    }

    it("counts a failed theirs-tree build as a skipped comparison in the verdict", () => {
      bootstrapFresh(project);
      const base = readLockOrThrow(project).baseVersion;
      const code = runCheckUpdate(
        { targetDir: project },
        {
          // An empty history and an absent coreDir: no upstream difference.
          history: historyWith({}, base),
          runningVersion: "99.0.0",
          coreDir: join(root, "no-core"),
        },
      );
      expect(code).toBe(0);
      expect(flatOutput()).toContain("  ! update preview skipped");
      expect(lastLine()).toMatch(SKIPPED);
      expect(theirsLeftovers()).toEqual([]);
    });

    it("counts a damaged migrations file as a skipped comparison in the verdict", () => {
      const { history } = unchangedProject();
      // Assumes CheckUpdateDeps.migrationsPath? points loadMigrations at a file.
      const migrationsPath = join(root, "migrations.json");
      writeFileSync(migrationsPath, "{ not json");
      const code = runCheckUpdate(
        { targetDir: project },
        { history, runningVersion: "99.0.0", migrationsPath },
      );
      expect(code).toBe(0);
      expect(flatOutput()).toMatch(/ {2}! migrations .*ignored/);
      expect(lastLine()).toMatch(SKIPPED);
    });

    it("never opens with a bare 'Up to date: base ...' verdict when a preview note was printed", () => {
      const { history } = unchangedProject();
      const migrationsPath = join(root, "migrations.json");
      writeFileSync(migrationsPath, "{ not json");
      runCheckUpdate(
        { targetDir: project },
        { history, runningVersion: "99.0.0", migrationsPath },
      );
      expect(output()).toContain("\nNotes\n");
      expect(lastLine()).not.toMatch(/^Up to date: base /);
    });

    it("never opens with a bare 'Up to date: base ...' verdict when the preview lists files", () => {
      bootstrapFresh(project);
      // The history says nothing changed upstream, yet the project's own
      // base snapshot is older, so the preview has something to report.
      simulateOlder(project, "lefthook.yml", "older: true\n");
      const history = historyWith(currentCoreHashes(), "1.0.0");
      runCheckUpdate(
        { targetDir: project },
        { history, runningVersion: "99.0.0" },
      );
      expect(output()).toContain("What an update would do");
      expect(lastLine()).not.toMatch(/^Up to date: base /);
    });

    it("notes a ledger pack the CLI no longer ships, saying its files are left alone", () => {
      bootstrapFresh(project);
      writeTree(project, {
        [LEDGER_PATH]: JSON.stringify({
          schemaVersion: 1,
          packs: [{ name: "retired-pack", cliVersion: "1.0.0" }],
        }),
      });
      runCheckUpdate(
        { targetDir: project, baseVersion: "1.0.0" },
        {
          history: historyWith(currentCoreHashes()),
          runningVersion: "99.0.0",
        },
      );
      const notes = flatOutput()
        .split("\n")
        .filter(
          (line) => line.startsWith("  ! ") && line.includes("retired-pack"),
        );
      expect(notes.some((line) => line.includes("no longer ships"))).toBe(true);
      expect(output()).not.toContain("not in the preview");
    });

    describe("preview failure handling", () => {
      // Assumes CheckUpdateDeps.classify? and CheckUpdateDeps.buildTheirs?
      // replace classifyProject and buildTheirsTree.
      it("keeps the report and the exit code when classification throws, and cleans up", () => {
        const { history } = olderProject();
        const code = runCheckUpdate(
          { targetDir: project },
          {
            history,
            runningVersion: "99.0.0",
            classify: () => {
              throw new Error("classifier exploded");
            },
          },
        );
        expect(code).toBe(3);
        expect(output()).toContain(
          "  ! update preview skipped: classifier exploded",
        );
        expect(output()).toContain("Update available:");
        expect(output()).not.toContain("What an update would do");
        expect(theirsLeftovers()).toEqual([]);
      });

      it("never lets a throwing cleanup replace a successful report", () => {
        const { history } = olderProject();
        let leftover = "";
        const code = runCheckUpdate(
          { targetDir: project },
          {
            history,
            runningVersion: "99.0.0",
            buildTheirs: (input: Parameters<typeof buildTheirsTree>[0]) => {
              const real = buildTheirsTree(input);
              leftover = real.dir;
              return {
                ...real,
                cleanup: () => {
                  throw new Error("cleanup failed");
                },
              };
            },
          },
        );
        rmSync(leftover, { recursive: true, force: true });
        expect(code).toBe(3);
        expect(output()).toContain("What an update would do");
        expect(output()).toContain("Update available:");
        // The path may be hard-split by wrapping, so compare without whitespace.
        const squash = (text: string): string => text.replaceAll(/\s+/g, "");
        const notesBlock = output().slice(output().indexOf("\nNotes\n"));
        expect(squash(notesBlock)).toContain(squash(leftover));
      });

      it("never lets a throwing cleanup replace the original preview failure", () => {
        const { history } = olderProject();
        const code = runCheckUpdate(
          { targetDir: project },
          {
            history,
            runningVersion: "99.0.0",
            classify: () => {
              throw new Error("classifier exploded");
            },
            buildTheirs: (input: Parameters<typeof buildTheirsTree>[0]) => {
              const real = buildTheirsTree(input);
              return {
                ...real,
                cleanup: () => {
                  real.cleanup();
                  throw new Error("cleanup failed");
                },
              };
            },
          },
        );
        expect(code).toBe(3);
        expect(output()).toContain(
          "  ! update preview skipped: classifier exploded",
        );
      });
    });

    describe("the project's origin reaches the classification", () => {
      function lockWith(origin: "fresh" | "adopt"): void {
        const lock = readLockOrThrow(project);
        writeFileSync(
          join(project, LOCK_FILE),
          serializeLock(
            buildLock({
              baseVersion: lock.baseVersion,
              origin,
              tokens: lock.tokens,
              via: lock.via,
              updatedAt: lock.updatedAt,
              skip: lock.skip,
              files: lock.files,
            }),
          ),
        );
      }
      function originSeen(): string[] {
        const seen: string[] = [];
        runCheckUpdate(
          { targetDir: project },
          {
            history: historyWith(
              currentCoreHashes(),
              readLockOrThrow(project).baseVersion,
            ),
            runningVersion: "99.0.0",
            classify: (input: Parameters<typeof classifyProject>[0]) => {
              seen.push(input.origin);
              return classifyProject(input);
            },
          },
        );
        return seen;
      }

      it.each([
        ["fresh", "fresh"],
        ["adopt", "adopted"],
      ] as const)(
        "a lock with origin %s is classified as %s",
        (lockOrigin, expected) => {
          bootstrapFresh(project);
          lockWith(lockOrigin);
          expect(originSeen()).toEqual([expected]);
        },
      );
    });
  },
);

describe("runCheckUpdate: a pack registered by the running CLI (M3L-269)", () => {
  it("does not list its tailored or ledger-dropped file as something an update would do", () => {
    const { tailored, dropped } = registeredPackProject(project, RUNNING);
    const code = runCheckUpdate(
      { targetDir: project, verbose: true },
      updateDeps(),
    );
    // The core change keeps the verdict at "update available"; the pack's
    // files must not be among the paths it would change.
    expect(code).toBe(3);
    const groups = new Map<string, string[]>();
    let current = "";
    for (const line of output().split("\n")) {
      const heading = /^ {2}(\S.*) \(\d+\)$/.exec(line);
      if (heading?.[1] !== undefined) {
        current = heading[1];
        groups.set(current, []);
      } else if (/^ {4}\S/.test(line) && groups.has(current)) {
        groups.get(current)?.push(line.trim().split(" -- ")[0] ?? "");
      }
    }
    expect(groups.get("update cleanly")).toEqual(["lefthook.yml"]);
    expect(groups.get("need review") ?? []).not.toContain(tailored);
    expect(groups.get("new") ?? []).not.toContain(dropped);
    expect([...groups.values()].flat()).toEqual(["lefthook.yml"]);
  });
});
