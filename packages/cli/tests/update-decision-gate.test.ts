// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `runUpdate` and the move of `inject-decision-gate.mjs` from the baseline
 * (1.x, lock source `core`) to the harness-extras pack. The guard hooks left
 * the baseline for the groundwork plugin, so an update never adds one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runUpdate } from "../src/update.js";
import { parseLock } from "../src/lock.js";
import { applyStaged, replayApply } from "./update-model-fixtures.js";
import {
  bootstrapFresh,
  readLockOrThrow,
  readText,
  sha256,
  simulateOlder,
} from "./update-classify-fixtures.js";
import {
  ADDED,
  changeLockFiles,
  currentCoreHashes,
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

/** The project's 1.x settings: the current ones, with the gate registered. */
function writeOldSettings(): void {
  const current = JSON.parse(readText(project, SETTINGS)) as Settings;
  const old: Settings = {
    ...current,
    hooks: { ...current.hooks, UserPromptSubmit: [gateEntry] },
  };
  simulateOlder(project, SETTINGS, `${JSON.stringify(old, null, 2)}\n`);
}

function legacyCoreProject(): void {
  bootstrapFresh(project);
  seedLegacyFile(project, GATE, gateText);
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

describe("runUpdate: a deleted hook is never left registered (Group X1)", () => {
  const HOOK_FILE = /\.claude\/hooks\/[\w./-]+\.mjs/gu;
  const NOTE = `${GATE} stays, because ${SETTINGS} could not drop its registration`;
  const REASON = `removed upstream, but ${SETTINGS} still registers it`;
  const json = (value: unknown): string =>
    `${JSON.stringify(value, null, 2)}\n`;
  const customised = { hooks: [{ ...gateEntry.hooks[0], timeout: 5 }] };

  /** The project's settings with `entry` as its UserPromptSubmit hook. */
  const withPrompt = (entry: object | undefined): object => {
    const current = JSON.parse(readText(project, SETTINGS)) as Settings;
    const { UserPromptSubmit: _dropped, ...others } = current.hooks;
    return {
      ...current,
      hooks:
        entry === undefined ? others : { ...others, UserPromptSubmit: [entry] },
    };
  };

  /** Applies the staged plan with the defaults, as `/customize update` does. */
  function applyDefaults(): void {
    const { ops, problems } = replayApply.planApply(
      readPlan(project),
      "defaults",
    );
    expect(problems).toEqual([]);
    const applied = applyStaged(project, {
      ops,
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(applied.problems).toEqual([]);
  }

  /** Hook files the project's settings.json names that are not on disk. */
  function registeredButMissing(): string[] {
    const text = readText(project, SETTINGS);
    return [...new Set(text.match(HOOK_FILE) ?? [])].filter(
      (path) => !existsSync(join(project, path)),
    );
  }

  /**
   * The gate is planned `keep`/skip with its note. With `apply`, the defaults
   * are then applied; without it (a project with no lock, which the apply
   * model refuses) the plan's own defaults are checked instead: no applied
   * action touches the gate or the settings.
   */
  function expectKept(apply = true): void {
    const plan = readPlan(project);
    expect(planEntry(plan, GATE)).toMatchObject({
      action: "keep",
      default: "skip",
      reason: REASON,
    });
    expect(plan.undetermined).toContain(NOTE);
    expect(plan.summary["delete"] ?? 0).toBe(
      plan.files.filter((file) => file.action === "delete").length,
    );
    expect(plan.summary["keep"] ?? 0).toBe(
      plan.files.filter((file) => file.action === "keep").length,
    );
    if (apply) applyDefaults();
    else {
      const applied = plan.files.filter(
        (file) =>
          file.default === "apply" &&
          (file.path === GATE || file.path === SETTINGS),
      );
      expect(applied).toEqual([]);
    }
    expect(existsSync(join(project, GATE))).toBe(true);
    expect(registeredButMissing()).toEqual([]);
  }

  it("keeps the gate in a lockless project whose settings.json conflicts", () => {
    bootstrapFresh(project);
    writeFileSync(join(project, GATE), gateText);
    rmSync(join(project, ".groundwork", "groundwork.lock.json"));
    const current = JSON.parse(readText(project, SETTINGS)) as Settings;
    writeFileSync(
      join(project, SETTINGS),
      json({
        ...current,
        attribution: { commit: "mine", pr: "mine" },
        hooks: { ...current.hooks, UserPromptSubmit: [gateEntry] },
      }),
    );
    const core = currentCoreHashes();
    delete core[ADDED];
    core[GATE] = sha256(gateText);
    core[SETTINGS] = sha256("{}\n");
    runUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { ...updateDeps(), history: historyWith(core) },
    );
    expect(planEntry(readPlan(project), SETTINGS).default).not.toBe("apply");
    const before = readText(project, SETTINGS);
    expectKept(false);
    expect(readText(project, SETTINGS)).toBe(before);
  });

  it("keeps the gate when the owner customised its UserPromptSubmit entry", () => {
    bootstrapFresh(project);
    seedLegacyFile(project, GATE, gateText);
    simulateOlder(
      project,
      SETTINGS,
      json(withPrompt(gateEntry)),
      json(withPrompt(customised)),
    );
    run();
    // Read before expectKept(): applying consumes the staging folder.
    const next = parseLock(readStaged(project, "lock-next.json"));
    expect(next.files.find((file) => file.path === GATE)).toMatchObject({
      source: "core",
      baseSha256: sha256(gateText),
    });
    expectKept();
  });

  it.each([
    ["is not JSON", "{ not json\n"],
    ["is a JSON array", "[]\n"],
    [
      "starts with a byte-order mark",
      () => String.fromCharCode(0xfeff) + json(withPrompt(customised)),
    ],
  ] as const)(
    "keeps the gate when the owner's settings.json %s",
    (_name, ours) => {
      bootstrapFresh(project);
      seedLegacyFile(project, GATE, gateText);
      simulateOlder(
        project,
        SETTINGS,
        json(withPrompt(gateEntry)),
        typeof ours === "string" ? ours : ours(),
      );
      run();
      expect(planEntry(readPlan(project), SETTINGS).action).not.toBe("take");
      expect(planEntry(readPlan(project), GATE)).toMatchObject({
        action: "keep",
        default: "skip",
      });
      expect(readPlan(project).undetermined).toContain(NOTE);
    },
  );

  it("keeps the gate when settings.json cannot be read as a file", () => {
    bootstrapFresh(project);
    seedLegacyFile(project, GATE, gateText);
    simulateOlder(project, SETTINGS, json(withPrompt(gateEntry)));
    rmSync(join(project, SETTINGS));
    mkdirSync(join(project, SETTINGS));
    run();
    expect(planEntry(readPlan(project), GATE).action).toBe("keep");
    expect(existsSync(join(project, GATE))).toBe(true);
  });

  it("still deletes an unedited gate whose registration the update drops", () => {
    legacyCoreProject();
    run();
    expect(planEntry(readPlan(project), GATE)).toMatchObject({
      action: "delete",
      default: "apply",
    });
    expect(readPlan(project).undetermined).not.toContain(NOTE);
    applyDefaults();
    expect(existsSync(join(project, GATE))).toBe(false);
    // The guard this fixture forgot is an ask-by-default add, so it may be
    // registered and absent: only the gate is this test's concern.
    expect(registeredButMissing()).not.toContain(GATE);
  });

  it("deletes the gate on a later update, once the owner removed the registration", () => {
    bootstrapFresh(project);
    seedLegacyFile(project, GATE, gateText);
    simulateOlder(
      project,
      SETTINGS,
      json(withPrompt(gateEntry)),
      json(withPrompt(customised)),
    );
    run();
    expect(planEntry(readPlan(project), GATE).action).toBe("keep");
    // The first update's defaults are applied, which records the lock.
    applyDefaults();
    expect(existsSync(join(project, GATE))).toBe(true);
    expect(
      readLockOrThrow(project).files.find((file) => file.path === GATE),
    ).toMatchObject({ source: "core" });
    // The owner drops the registration; a newer release makes an update available.
    writeFileSync(join(project, SETTINGS), json(withPrompt(undefined)));
    const lock = readLockOrThrow(project);
    simulateOlder(project, TAKE, "older: true\n", undefined, lock.baseVersion);
    const core = currentCoreHashes();
    delete core[ADDED];
    runUpdate(
      { targetDir: project },
      {
        history: historyWith(core, lock.baseVersion),
        runningVersion: "99.9.0",
      },
    );
    expect(planEntry(readPlan(project), GATE)).toMatchObject({
      action: "delete",
      default: "apply",
    });
    // The model applies only a plan staged at its own release (99.0.0), so
    // the second plan is checked, not applied: nothing registers the gate.
    expect(readPlan(project).undetermined).not.toContain(NOTE);
    expect(readText(project, SETTINGS)).not.toContain("inject-decision-gate");
  });

  describe("settings.json merged in the plan but refused when staged", () => {
    const OWNER = { "owner-note": "mine" };
    /** ours: the base plus an unrelated owner key, with `bytes` as the file. */
    function mergedSettingsProject(
      write?: (text: string) => string | Buffer,
    ): void {
      bootstrapFresh(project);
      seedLegacyFile(project, GATE, gateText);
      const base = withPrompt(gateEntry);
      const ours = json({ ...base, ...OWNER });
      simulateOlder(project, SETTINGS, json(base));
      if (write === undefined) writeFileSync(join(project, SETTINGS), ours);
      else writeFileSync(join(project, SETTINGS), write(ours));
    }

    it.each([
      [
        "a byte-order mark",
        (text: string) => String.fromCharCode(0xfeff) + text,
      ],
      [
        "invalid UTF-8",
        (text: string) =>
          Buffer.concat([
            Buffer.from(text.replace("mine", "mi")),
            Buffer.from([0xff]),
            Buffer.from("ne"),
          ])
            // The 0xff byte sits inside the owner's string value.
            .subarray(0),
      ],
    ] as const)("keeps the gate when ours has %s", (_name, write) => {
      mergedSettingsProject(write);
      run();
      expect(planEntry(readPlan(project), GATE)).toMatchObject({
        action: "keep",
        default: "skip",
      });
      applyDefaults();
      expect(existsSync(join(project, GATE))).toBe(true);
      expect(registeredButMissing()).toEqual([]);
    });

    it("deletes the gate when the same merge is clean, and the merged settings drop it", () => {
      mergedSettingsProject();
      run();
      expect(planEntry(readPlan(project), SETTINGS)).toMatchObject({
        action: "merge",
        default: "apply",
      });
      expect(planEntry(readPlan(project), GATE)).toMatchObject({
        action: "delete",
        default: "apply",
      });
      applyDefaults();
      expect(existsSync(join(project, GATE))).toBe(false);
      const merged = readText(project, SETTINGS);
      expect(merged).not.toContain("inject-decision-gate.mjs");
      expect(merged).toContain("owner-note");
      expect(registeredButMissing()).toEqual([]);
    });
  });
});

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

  it("stages settings without the gate registration, and adds no guard registration", () => {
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
    expect(registrations(settings, "guard-readonly-bash.mjs")).toBe(0);
  });

  it("never plans guard-readonly-bash.mjs as an add: the plugin runs the guards", () => {
    legacyCoreProject();
    const core = currentCoreHashes();
    delete core[GUARD];
    runUpdate(
      { targetDir: project, baseVersion: "1.0.0" },
      { history: historyWith(core), runningVersion: RUNNING },
    );
    expect(
      readPlan(project).files.some(
        (file) => file.path === GUARD && file.action === "add",
      ),
    ).toBe(false);
    expect(existsSync(join(project, GUARD))).toBe(false);
  });

  it("keeps an edited 1.x copy, still registered, and never plans it as a delete", () => {
    legacyCoreProject();
    writeFileSync(join(project, GATE), `${gateText}// local\n`);
    // An edited gate alone makes nothing actionable, so seed another upstream
    // change to get a plan staged.
    simulateOlder(project, TAKE, "older: true\n");
    const before = readText(project, SETTINGS);
    run();
    const plan = readPlan(project);
    expect(
      plan.files.some((file) => file.path === GATE && file.action === "delete"),
    ).toBe(false);
    const next = parseLock(readStaged(project, "lock-next.json"));
    expect(next.files.find((file) => file.path === GATE)).toMatchObject({
      source: "core",
      baseSha256: sha256(gateText),
    });
    const staged = plan.files.find((file) => file.path === SETTINGS)?.staged;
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
    expect(next.files.some((file) => file.path === GUARD)).toBe(false);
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
