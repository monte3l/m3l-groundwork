// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `runUpdate` and the move of `inject-decision-gate.mjs` from the baseline
 * (1.x, lock source `core`) to the harness-extras pack, together with the
 * baseline's new `guard-readonly-bash.mjs` registration.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runUpdate } from "../src/update.js";
import { parseLock } from "../src/lock.js";
import {
  bootstrapFresh,
  readLockOrThrow,
  readText,
  sha256,
  simulateOlder,
} from "./update-classify-fixtures.js";
import {
  changeLockFiles,
  currentCoreHashes,
  forgetFile,
  historyWith,
  planEntry,
  readPlan,
  readStaged,
  RUNNING,
  seedLegacyFile,
  TAKE,
  updateDeps,
  UPDATE_DIR,
} from "./update-fixtures.js";

const GATE = ".claude/hooks/inject-decision-gate.mjs";
const GUARD = ".claude/hooks/guard-readonly-bash.mjs";
const SETTINGS = ".claude/settings.json";

const gateText = readFileSync(
  join(
    import.meta.dirname,
    "../../..",
    "templates/packs/harness-extras/files",
    GATE,
  ),
  "utf8",
);

let root: string;
let project: string;
let savedGlobal: string | undefined;
let savedNoSystem: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "update-gate-"));
  project = join(root, "project");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  savedGlobal = process.env["GIT_CONFIG_GLOBAL"];
  savedNoSystem = process.env["GIT_CONFIG_NOSYSTEM"];
  process.env["GIT_CONFIG_GLOBAL"] = "/dev/null";
  process.env["GIT_CONFIG_NOSYSTEM"] = "1";
});

afterEach(() => {
  const restore = (key: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  restore("GIT_CONFIG_GLOBAL", savedGlobal);
  restore("GIT_CONFIG_NOSYSTEM", savedNoSystem);
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const gateEntry = {
  hooks: [
    {
      type: "command",
      command: "node",
      args: [`\${CLAUDE_PROJECT_DIR}/${GATE}`],
      timeout: 30,
    },
  ],
};

interface HookGroup {
  matcher?: string;
  hooks: { args?: string[] }[];
}
interface Settings {
  hooks: Record<string, HookGroup[]>;
}

const registrations = (settings: Settings, script: string): number =>
  Object.values(settings.hooks)
    .flat()
    .flatMap((group) => group.hooks)
    .filter((hook) => hook.args?.some((arg) => arg.endsWith(script))).length;

/** The project's 1.x settings: the current ones, with the gate and without the guard. */
function writeOldSettings(): void {
  const current = JSON.parse(readText(project, SETTINGS)) as Settings;
  const pre = current.hooks["PreToolUse"] ?? [];
  const old: Settings = {
    ...current,
    hooks: {
      ...current.hooks,
      PreToolUse: pre.map((group) => ({
        ...group,
        hooks: group.hooks.filter(
          (hook) =>
            !hook.args?.some((arg) => arg.endsWith("guard-readonly-bash.mjs")),
        ),
      })),
      UserPromptSubmit: [gateEntry],
    },
  };
  simulateOlder(project, SETTINGS, `${JSON.stringify(old, null, 2)}\n`);
}

function legacyCoreProject(): void {
  bootstrapFresh(project);
  seedLegacyFile(project, GATE, gateText);
  forgetFile(project, GUARD);
  writeOldSettings();
}

const stagedSettings = (): Settings => {
  const entry = planEntry(readPlan(project), SETTINGS);
  const rel = entry.staged.merged ?? entry.staged.theirs;
  if (rel === undefined) throw new Error("settings.json has nothing staged");
  return JSON.parse(readStaged(project, rel)) as Settings;
};

const run = (): number =>
  runUpdate({ targetDir: project, baseVersion: "1.0.0" }, updateDeps());

describe("runUpdate: the decision gate leaves the baseline", () => {
  it("plans an unedited 1.x core copy as a delete, leaving the project file alone", () => {
    legacyCoreProject();
    run();
    const entry = planEntry(readPlan(project), GATE);
    expect(entry).toMatchObject({ action: "delete", default: "apply" });
    expect(entry.staged).toEqual({});
    const next = parseLock(readStaged(project, "lock-next.json"));
    expect(next.files.some((file) => file.path === GATE)).toBe(false);
    expect(readText(project, GATE)).toBe(gateText);
  });

  it("stages settings without the gate registration and with guard-readonly-bash", () => {
    legacyCoreProject();
    expect(
      registrations(
        JSON.parse(readText(project, SETTINGS)) as Settings,
        "inject-decision-gate.mjs",
      ),
    ).toBe(1);
    run();
    const settings = stagedSettings();
    expect(registrations(settings, "inject-decision-gate.mjs")).toBe(0);
    expect(registrations(settings, "guard-readonly-bash.mjs")).toBe(1);
  });

  it("plans guard-readonly-bash.mjs as an add when the project lacks it", () => {
    legacyCoreProject();
    // The 1.0.0 release shipped no guard, so the history does not list it.
    const core = currentCoreHashes();
    delete core[GUARD];
    runUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(core), runningVersion: RUNNING },
    );
    expect(planEntry(readPlan(project), GUARD).action).toBe("add");
  });

  it("asks for review, skipped by default, when the 1.x copy was edited locally", () => {
    legacyCoreProject();
    writeFileSync(join(project, GATE), `${gateText}// local\n`);
    run();
    const entry = planEntry(readPlan(project), GATE);
    expect(entry).toMatchObject({ action: "review", default: "skip" });
    expect(JSON.stringify(entry)).toContain("changed locally");
    const next = parseLock(readStaged(project, "lock-next.json"));
    expect(next.files.find((file) => file.path === GATE)).toMatchObject({
      source: "core",
      baseSha256: sha256(gateText),
    });
    expect(readText(project, GATE)).toBe(`${gateText}// local\n`);
  });

  it("keeps the gate and re-records it as pack-owned when another upstream change makes an update available", () => {
    bootstrapFresh(project, ["harness-extras"]);
    changeLockFiles(project, (files) =>
      files.map((file) =>
        file.path === GATE ? { ...file, source: "core" } : file,
      ),
    );
    simulateOlder(project, TAKE, "older: true\n");
    const before = readText(project, SETTINGS);
    run();
    const plan = readPlan(project);
    expect(planEntry(plan, GATE).action).toBe("current");
    const next = parseLock(readStaged(project, "lock-next.json"));
    expect(next.files.find((file) => file.path === GATE)).toMatchObject({
      source: "pack:harness-extras",
      status: "installed",
    });
    expect(next.files.find((file) => file.path === GUARD)).toMatchObject({
      source: "core",
    });
    // A `current` settings entry stages nothing: the project's own file stands.
    const settingsEntry = plan.files.find((file) => file.path === SETTINGS);
    const staged = settingsEntry?.staged;
    const settingsText =
      staged?.merged !== undefined || staged?.theirs !== undefined
        ? JSON.stringify(stagedSettings())
        : before;
    expect(
      registrations(
        JSON.parse(settingsText) as Settings,
        "inject-decision-gate.mjs",
      ),
    ).toBe(1);
  });

  it("re-records a locally edited gate left alone under its theirs-tree owner, keeping its base hash and status", () => {
    bootstrapFresh(project, ["harness-extras"]);
    const original = readLockOrThrow(project).files.find(
      (file) => file.path === GATE,
    );
    changeLockFiles(project, (files) =>
      files.map((file) =>
        file.path === GATE ? { ...file, source: "core" } : file,
      ),
    );
    writeFileSync(join(project, GATE), `${gateText}// local\n`);
    simulateOlder(project, TAKE, "older: true\n");
    run();
    const entry = planEntry(readPlan(project), GATE);
    // Observed action; whatever it is, it must not advance by default.
    expect(["keep", "skip", "review", "conflict"]).toContain(entry.action);
    expect(entry.default).not.toBe("apply");
    const next = parseLock(readStaged(project, "lock-next.json"));
    expect(next.files.find((file) => file.path === GATE)).toMatchObject({
      source: "pack:harness-extras",
      baseSha256: original?.baseSha256,
      status: "installed",
    });
    expect(readText(project, GATE)).toBe(`${gateText}// local\n`);
  });

  it("stages nothing when nothing else changed, so the lock's core record of the gate is not repaired (known limit)", () => {
    bootstrapFresh(project, ["harness-extras"]);
    changeLockFiles(project, (files) =>
      files.map((file) =>
        file.path === GATE ? { ...file, source: "core" } : file,
      ),
    );
    const before = readText(project, SETTINGS);
    run();
    // Nothing differs from the running release, so no plan is staged and
    // the gate is not planned as a delete.
    expect(existsSync(join(project, UPDATE_DIR))).toBe(false);
    expect(readText(project, GATE)).toBe(gateText);
    expect(readText(project, SETTINGS)).toBe(before);
    expect(
      registrations(JSON.parse(before) as Settings, "inject-decision-gate.mjs"),
    ).toBe(1);
  });
});
