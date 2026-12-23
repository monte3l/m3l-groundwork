// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `runUpdate` and the guard hooks, helpers and `/customize` copy that the
 * groundwork plugin replaces: what an update from 1.10.0 and from 1.11.0
 * keeps, refreshes and (with `pluginInstalled`) removes. Projects are built
 * from a fresh bootstrap plus the 1.x copies seeded from the plugin payload,
 * with the real 1.x `.claude/settings.json` from the committed template history.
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
import { dirname, join } from "node:path";
import { templateHistoryPath } from "../src/assets.js";
import {
  BASE_DIR,
  BASE_SUFFIX,
  LOCK_FILE,
  buildLock,
  parseLock,
  serializeLock,
} from "../src/lock.js";
import { LEDGER_PATH } from "../src/pack-installation.js";
import type { TemplateHistory } from "../src/template-history.js";
import { buildTheirsTree } from "../src/theirs-tree.js";
import { runUpdate } from "../src/update.js";
import {
  bootstrapFresh,
  readLockOrThrow,
  readText,
  sha256,
  simulateOlder,
} from "./update-classify-fixtures.js";
import {
  ADDED,
  RUNNING,
  changeLockFiles,
  currentCoreHashes,
  planEntry,
  readPlan,
  readStaged,
  seedLegacyFile,
} from "./update-fixtures.js";
import type { UpdatePlan } from "./update-fixtures.js";
import { applyStaged, replayApply } from "./update-model-fixtures.js";
import {
  CORE_GUARD_NAMES,
  HELPERS,
  guardPath,
  payloadText,
  record,
  skillFiles,
  writeText,
} from "./update-plugin-fixtures.js";

const SETTINGS = ".claude/settings.json";
const BOM = String.fromCharCode(0xfeff);
const GATE = ".claude/hooks/inject-decision-gate.mjs";
const READONLY = guardPath("guard-readonly-bash.mjs");
const EDITABLE = guardPath("guard-js-extension.mjs");
const VERSIONS = ["1.10.0", "1.11.0"] as const;
const EDITED = "edited since it was installed";
const NOT_CONFIRMED = "the groundwork plugin is not confirmed as installed";
const STAY_NOTE =
  "the guard hooks stay: this update cannot drop their entries from .claude/settings.json by itself";

const gateText = readFileSync(
  join(
    import.meta.dirname,
    "../../..",
    "templates/packs/harness-extras/files",
    GATE,
  ),
  "utf8",
);

interface Handler {
  type?: string;
  command?: string;
  args?: string[];
  timeout?: number;
  onFailure?: string;
}
interface Settings extends Record<string, unknown> {
  hooks?: Record<string, { matcher?: string; hooks: Handler[] }[]>;
}
type PluginPlan = UpdatePlan & {
  plugin: {
    id: string;
    confirmed: boolean;
    removes: { hooks: string[]; skill: boolean };
    keeps: { hooks: { path: string; reason: string }[]; skill: string | null };
  };
};

let root: string;
let project: string;
let lines: string[];
let savedGlobal: string | undefined;
let savedNoSystem: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "update-plugin-"));
  project = join(root, "project");
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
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

/** A release's `.claude/settings.json` text, from the committed history. */
function releaseSettings(version: string): string {
  const history = JSON.parse(readFileSync(templateHistoryPath(), "utf8")) as {
    versions: Record<string, { core: Record<string, string> }>;
    blobs: Record<string, string>;
  };
  const hash = history.versions[version]?.core[SETTINGS];
  const blob = hash === undefined ? undefined : history.blobs[hash];
  if (blob === undefined) throw new Error(`no ${version} settings in history`);
  return blob;
}

/** Adds a project file recorded in the lock with a base snapshot. */
function seed(path: string, text: string, source = "core"): void {
  writeText(project, path, text);
  const snapshot = join(project, BASE_DIR, `${path}${BASE_SUFFIX}`);
  mkdirSync(dirname(snapshot), { recursive: true });
  writeFileSync(snapshot, text);
  changeLockFiles(project, (files) => [
    ...files.filter((file) => file.path !== path),
    record(path, text, source),
  ]);
}

interface OldProject {
  version: string;
  history: TemplateHistory;
}

/**
 * A project installed from `version`: a fresh bootstrap, then the 1.x guard
 * hooks, helpers, `/customize` skill and decision gate it held, recorded in
 * the lock, and that release's settings.
 */
function oldProject(
  version: string,
  options: {
    skill?: boolean;
    gate?: boolean;
    settings?: (settings: Settings) => Settings;
  } = {},
): OldProject {
  bootstrapFresh(project);
  const hashes = currentCoreHashes();
  delete hashes[ADDED];
  const copies: [string, string][] = [
    ...CORE_GUARD_NAMES.map((name): [string, string] => [
      guardPath(name),
      payloadText(name),
    ]),
    ...HELPERS.map((helper): [string, string] => [
      helper.path,
      payloadText(helper.payload),
    ]),
  ];
  for (const [path, text] of copies) {
    seedLegacyFile(project, path, text);
    hashes[path] = sha256(text);
  }
  if (options.skill !== false)
    for (const [path, text] of Object.entries(skillFiles())) {
      seed(path, text, "skill");
      hashes[path] = sha256(text);
    }
  if (options.gate !== false) {
    seedLegacyFile(project, GATE, gateText);
    hashes[GATE] = sha256(gateText);
  }
  const blob = releaseSettings(version);
  hashes[SETTINGS] = sha256(blob);
  const ours =
    options.settings === undefined
      ? undefined
      : `${JSON.stringify(options.settings(JSON.parse(blob) as Settings), null, 2)}\n`;
  simulateOlder(project, SETTINGS, blob, ours, version);
  return {
    version,
    history: {
      schemaVersion: 1,
      versions: { [version]: { core: hashes, packs: {} } },
      blobs: { [sha256(blob)]: blob },
    },
  };
}

function update(old: OldProject, pluginInstalled?: boolean): number {
  return runUpdate(
    {
      targetDir: project,
      baseVersion: old.version,
      ...(pluginInstalled === undefined ? {} : { pluginInstalled }),
    },
    { history: { history: old.history }, runningVersion: RUNNING },
  );
}

const plan = (): PluginPlan => readPlan(project) as PluginPlan;
const output = (): string => lines.join("\n");

/** What the settings would be once the staged update is applied. */
function finalSettings(): Settings {
  const staged = planEntry(plan(), SETTINGS).staged;
  const rel = staged.merged ?? staged.theirs;
  return JSON.parse(
    rel === undefined ? readText(project, SETTINGS) : readStaged(project, rel),
  ) as Settings;
}

const registers = (settings: Settings, path: string): boolean =>
  JSON.stringify(settings.hooks ?? {}).includes(`/${path}"`);

const planned = (path: string): { action: string; default: string } =>
  planEntry(plan(), path);

const GUARD_PATHS = CORE_GUARD_NAMES.map(guardPath);
const HELPER_PATHS = HELPERS.map((helper) => helper.path);
const SKILL_PATHS = Object.keys(skillFiles());

const handlerOf = (path: string, extra: Handler = {}): Handler => ({
  type: "command",
  command: "node",
  args: [`\${CLAUDE_PROJECT_DIR}/${path}`],
  timeout: 30,
  ...extra,
});

describe.each(VERSIONS)("runUpdate from %s", (version) => {
  describe("without --plugin-installed", () => {
    it("deletes no guard, helper or skill file, and plans none as a delete by default", () => {
      const old = oldProject(version);
      update(old);
      const deletes = plan()
        .files.filter((file) => file.action === "delete")
        .map((file) => file.path);
      for (const path of [...GUARD_PATHS, ...HELPER_PATHS, ...SKILL_PATHS])
        expect(deletes).not.toContain(path);
    });

    it("keeps every guard registered and names the plugin in the staged settings", () => {
      const old = oldProject(version);
      update(old);
      const settings = finalSettings();
      for (const path of GUARD_PATHS)
        expect(registers(settings, path)).toBe(true);
      expect(settings["enabledPlugins"]).toEqual({
        "groundwork@monte3l": true,
      });
      expect(settings["extraKnownMarketplaces"]).toEqual({
        monte3l: { source: { source: "github", repo: "monte3l/m3l-plugins" } },
      });
    });

    it("does not add guard-readonly-bash to a core-only project", () => {
      const old = oldProject(version);
      update(old);
      expect(
        plan().files.some(
          (file) => file.path === READONLY && file.action === "add",
        ),
      ).toBe(false);
      expect(registers(finalSettings(), READONLY)).toBe(false);
      const next = parseLock(readStaged(project, "lock-next.json"));
      expect(next.files.some((file) => file.path === READONLY)).toBe(false);
    });

    it("records the kept copies in lock-next and reports them in plan.plugin", () => {
      const old = oldProject(version);
      update(old);
      const next = parseLock(readStaged(project, "lock-next.json"));
      for (const path of [...GUARD_PATHS, ...HELPER_PATHS])
        expect(next.files.find((file) => file.path === path)).toMatchObject({
          source: "core",
          status: "installed",
        });
      expect(plan().plugin).toEqual({
        id: "groundwork@monte3l",
        confirmed: false,
        removes: { hooks: [], skill: false },
        keeps: {
          hooks: [...GUARD_PATHS]
            .sort()
            .map((path) => ({ path, reason: NOT_CONFIRMED })),
          skill: NOT_CONFIRMED,
        },
      });
    });

    it("prints no plugin line, and keeps the project's own /customize for the next step", () => {
      const old = oldProject(version);
      update(old);
      expect(output()).not.toContain("groundwork plugin:");
      expect(lines.at(-1)).toContain("next: run /customize update");
    });
  });

  describe("with --plugin-installed", () => {
    it("plans every unedited guard, helper and skill file as a delete applied by default, with nothing staged", () => {
      const old = oldProject(version);
      update(old, true);
      for (const path of [...GUARD_PATHS, ...HELPER_PATHS, ...SKILL_PATHS]) {
        expect(planned(path)).toMatchObject({
          action: "delete",
          default: "apply",
        });
        expect(planEntry(plan(), path).staged).toEqual({});
        expect(existsSync(join(project, path))).toBe(true);
      }
      const next = parseLock(readStaged(project, "lock-next.json"));
      for (const path of [...GUARD_PATHS, ...HELPER_PATHS, ...SKILL_PATHS])
        expect(next.files.some((file) => file.path === path)).toBe(false);
    });

    it("drops exactly the guard registrations and keeps post-edit-verify", () => {
      const old = oldProject(version);
      update(old, true);
      const settings = finalSettings();
      expect(JSON.stringify(settings.hooks)).not.toContain("guard-");
      expect(registers(settings, ".claude/hooks/post-edit-verify.mjs")).toBe(
        true,
      );
      expect(planned(SETTINGS)).toMatchObject({
        action: "take",
        default: "apply",
      });
    });

    it("keeps the owner's own hooks and a pack's hook while dropping the guards (a merge)", () => {
      const own = handlerOf("scripts/own-hook.mjs");
      const pack = handlerOf(".claude/hooks/guard-shell-portability.mjs");
      const old = oldProject(version, {
        settings: (settings) => ({
          ...settings,
          hooks: {
            ...settings.hooks,
            PreToolUse: [
              ...(settings.hooks?.["PreToolUse"] ?? []),
              { matcher: "Bash", hooks: [own, pack] },
            ],
          },
        }),
      });
      update(old, true);
      expect(planned(SETTINGS)).toMatchObject({
        action: "merge",
        default: "apply",
      });
      expect(finalSettings().hooks?.["PreToolUse"]).toEqual([
        { matcher: "Bash", hooks: [own, pack] },
      ]);
    });

    it("says what it removes, in one line after the staged line", () => {
      const old = oldProject(version);
      update(old, true);
      const at = lines.findIndex((line) => line.startsWith("staged update"));
      const line = lines.find((l) => l.startsWith("groundwork plugin:"));
      expect(at).toBeGreaterThan(-1);
      expect(lines.indexOf(line ?? "")).toBeGreaterThan(at);
      expect(line).toContain(
        `removes ${String(GUARD_PATHS.length + HELPER_PATHS.length)} hook file(s) and the /customize copy`,
      );
      expect(line).not.toContain("keeps");
      expect(lines.at(-1)).toBe("next: run /groundwork:customize update");
    });

    it("reports the removal in plan.plugin", () => {
      const old = oldProject(version);
      update(old, true);
      expect(plan().plugin).toEqual({
        id: "groundwork@monte3l",
        confirmed: true,
        removes: {
          hooks: [...[...GUARD_PATHS].sort(), ...[...HELPER_PATHS].sort()],
          skill: true,
        },
        keeps: { hooks: [], skill: null },
      });
    });

    it("keeps an edited guard, registered, with the helpers it imports, and removes the rest", () => {
      const old = oldProject(version);
      writeFileSync(
        join(project, EDITABLE),
        `${payloadText("guard-js-extension.mjs")}// mine\n`,
      );
      update(old, true);
      expect(planned(EDITABLE).action).not.toBe("delete");
      expect(planned(EDITABLE).default).not.toBe("apply");
      expect(registers(finalSettings(), EDITABLE)).toBe(true);
      expect(planned(".claude/hooks/lib/hook-context.mjs").action).not.toBe(
        "delete",
      );
      expect(planned(".claude/hooks/lib/agent-roster.mjs").action).toBe(
        "delete",
      );
      expect(planned("bin/lib/signed-range.mjs").action).toBe("delete");
      for (const path of GUARD_PATHS.filter((p) => p !== EDITABLE)) {
        expect(planned(path).action).toBe("delete");
        expect(registers(finalSettings(), path)).toBe(false);
      }
      expect(plan().plugin.keeps.hooks).toEqual([
        { path: EDITABLE, reason: EDITED },
      ]);
      expect(output()).toContain("keeps 1 guard hook(s)");
      expect(readText(project, EDITABLE)).toContain("// mine");
    });

    it("never deletes a guard whose registration the owner customised, and says so", () => {
      const old = oldProject(version, {
        settings: (settings) => {
          const pre = (settings.hooks?.["PreToolUse"] ?? []).map((group) => ({
            ...group,
            hooks: group.hooks.map((hook) =>
              hook.args?.some((arg) => arg.endsWith("guard-js-extension.mjs"))
                ? { ...hook, timeout: 5 }
                : hook,
            ),
          }));
          return { ...settings, hooks: { ...settings.hooks, PreToolUse: pre } };
        },
      });
      update(old, true);
      const settings = finalSettings();
      for (const path of GUARD_PATHS) {
        if (registers(settings, path))
          expect(planned(path).action).not.toBe("delete");
      }
      expect(registers(settings, EDITABLE)).toBe(true);
      for (const path of GUARD_PATHS)
        expect(planned(path).action).not.toBe("delete");
      expect(output().replace(/\s+/g, " ")).toContain(STAY_NOTE);
      expect(plan().plugin.keeps.hooks.map((hook) => hook.path)).toEqual(
        expect.arrayContaining(GUARD_PATHS),
      );
    });

    it("keeps guard-readonly-bash from harness-extras registered, even confirmed (recorded as the pack's)", () => {
      const old = oldProject(version, {
        settings: (settings) => ({
          ...settings,
          hooks: {
            ...settings.hooks,
            PreToolUse: (settings.hooks?.["PreToolUse"] ?? []).map((group) =>
              group.matcher === "Bash"
                ? {
                    ...group,
                    hooks: [
                      ...group.hooks,
                      handlerOf(READONLY, { onFailure: "block" }),
                    ],
                  }
                : group,
            ),
          },
        }),
      });
      seed(
        READONLY,
        payloadText("guard-readonly-bash.mjs"),
        "pack:harness-extras",
      );
      update(old, true);
      expect(planned(READONLY).action).not.toBe("delete");
      expect(registers(finalSettings(), READONLY)).toBe(true);
      expect(plan().plugin.keeps.hooks).toContainEqual({
        path: READONLY,
        reason: 'installed by pack "harness-extras"',
      });
    });
  });

  it("keeps every guard when settings.local.json cannot be checked, and the staged plan says why", () => {
    const old = oldProject(version);
    writeText(project, ".claude/settings.local.json", "{nope");
    update(old, true);
    for (const path of GUARD_PATHS)
      expect(planned(path).action).not.toBe("delete");
    const reasons = plan().plugin.keeps.hooks.map((hook) => hook.reason);
    expect(reasons.length).toBeGreaterThanOrEqual(GUARD_PATHS.length);
    for (const reason of reasons) {
      expect(reason).toMatch(
        /^\.claude\/settings\.local\.json could not be checked \(/u,
      );
      expect(reason).not.toContain(project);
    }
    expect(registers(finalSettings(), EDITABLE)).toBe(true);
  });

  describe("a settings.json the CLI cannot read as plain JSON, with an owner's own key", () => {
    const own = "OWNKEYVALUE";
    const ownSettings = (settings: Settings): Settings => ({
      ...settings,
      ownKey: own,
    });

    it.each([
      ["a BOM", (text: string): Buffer => Buffer.from(`${BOM}${text}`, "utf8")],
      [
        "an invalid UTF-8 byte inside a string",
        (text: string): Buffer => {
          const at = text.indexOf(own);
          return Buffer.concat([
            Buffer.from(text.slice(0, at), "utf8"),
            Buffer.from([0xff]),
            Buffer.from(text.slice(at + own.length), "utf8"),
          ]);
        },
      ],
      [
        "a trailing comma",
        (text: string): Buffer =>
          Buffer.from(`${text.trimEnd().slice(0, -1).trimEnd()},\n}\n`, "utf8"),
      ],
    ])(
      "never plans a guard as a delete with --plugin-installed when settings.json has %s",
      (_name, damage) => {
        const old = oldProject(version, { settings: ownSettings });
        const text = readText(project, SETTINGS);
        writeFileSync(join(project, SETTINGS), damage(text));
        update(old, true);
        const deletes = plan()
          .files.filter((file) => file.action === "delete")
          .map((file) => file.path);
        for (const path of [...GUARD_PATHS, ...HELPER_PATHS])
          expect(deletes).not.toContain(path);
        expect(output().replace(/\s+/g, " ")).toContain(STAY_NOTE);
      },
    );
  });

  it("with --plugin-installed, an up-to-date rebuilt plan still prints the plugin line and the keep note after the up-to-date line", () => {
    const old = oldProject(version);
    update(old);
    const first = replayApply.planApply(readPlan(project), "defaults");
    expect(first.problems).toEqual([]);
    expect(
      applyStaged(project, { ops: first.ops, now: "2026-01-01T00:00:00.000Z" })
        .problems,
    ).toEqual([]);
    // A BOM makes the project's settings.json unreadable as plain JSON.
    writeFileSync(
      join(project, SETTINGS),
      `${BOM}${readText(project, SETTINGS)}`,
    );
    // An edited /customize file keeps the skill copy whole. Otherwise the
    // confirmed run would still plan the unedited skill copy as a delete, and
    // the plan would not be up to date.
    const editedSkillFile = ".claude/skills/customize/update.md";
    writeFileSync(
      join(project, editedSkillFile),
      `${readText(project, editedSkillFile)}\nmine\n`,
    );

    lines.length = 0;
    update({ version, history: old.history });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^already up to date/u);

    lines.length = 0;
    update({ version, history: old.history }, true);
    expect(lines[0]).toMatch(/^already up to date/u);
    for (const path of GUARD_PATHS)
      expect(existsSync(join(project, path)), path).toBe(true);
    expect(
      lines.findIndex((line) => line.startsWith("groundwork plugin:")),
    ).toBeGreaterThan(0);
    expect(output().replace(/\s+/g, " ")).toContain(STAY_NOTE);
  });

  it("reports a temporary directory that cannot be removed to the user, never in plan.json", () => {
    // An owner-customised guard registration makes the update rebuild its
    // theirs tree with the hooks kept: the first tree is cleaned up mid-run.
    const old = oldProject(version, {
      settings: (settings) => ({
        ...settings,
        hooks: {
          ...settings.hooks,
          PreToolUse: (settings.hooks?.["PreToolUse"] ?? []).map((group) => ({
            ...group,
            hooks: group.hooks.map((hook) =>
              hook.args?.some((arg) => arg.endsWith("guard-js-extension.mjs"))
                ? { ...hook, timeout: 5 }
                : hook,
            ),
          })),
        },
      }),
    });
    const leftovers: string[] = [];
    runUpdate(
      { targetDir: project, baseVersion: old.version, pluginInstalled: true },
      {
        history: { history: old.history },
        runningVersion: RUNNING,
        buildTheirs: (input: Parameters<typeof buildTheirsTree>[0]) => {
          const real = buildTheirsTree(input);
          leftovers.push(real.dir);
          return {
            ...real,
            cleanup: () => {
              throw new Error("cleanup failed");
            },
          };
        },
      },
    );
    for (const dir of leftovers) rmSync(dir, { recursive: true, force: true });
    expect(leftovers.length).toBeGreaterThan(0);
    expect(output()).toContain("could not remove the temporary directory");
    const planText = readFileSync(
      join(project, ".groundwork/update/plan.json"),
      "utf8",
    );
    expect(planText).not.toContain("temporary directory");
    for (const dir of leftovers) expect(planText).not.toContain(dir);
    expect(plan().undetermined.join("\n")).not.toContain("temporary");
  });

  it("keeps a guard that only the ledger lists as the pack's, registered, with no lock record", () => {
    const old = oldProject(version, {
      settings: (settings) => ({
        ...settings,
        hooks: {
          ...settings.hooks,
          PreToolUse: (settings.hooks?.["PreToolUse"] ?? []).map((group) =>
            group.matcher === "Bash"
              ? {
                  ...group,
                  hooks: [
                    ...group.hooks,
                    handlerOf(READONLY, { onFailure: "block" }),
                  ],
                }
              : group,
          ),
        },
      }),
    });
    writeText(project, READONLY, payloadText("guard-readonly-bash.mjs"));
    writeFileSync(
      join(project, LEDGER_PATH),
      JSON.stringify({
        schemaVersion: 1,
        packs: [
          {
            name: "harness-extras",
            cliVersion: "1.11.0",
            files: [{ path: READONLY }],
          },
        ],
      }),
    );
    update(old, true);
    expect(
      plan().files.some(
        (file) => file.path === READONLY && file.action === "delete",
      ),
    ).toBe(false);
    expect(registers(finalSettings(), READONLY)).toBe(true);
    expect(plan().plugin.keeps.hooks).toContainEqual({
      path: READONLY,
      reason: 'installed by pack "harness-extras"',
    });
  });

  describe("the decision gate a 1.x update left recorded as core", () => {
    it("stays, and is re-recorded as the pack's, when harness-extras is in the ledger", () => {
      const old = oldProject(version);
      writeFileSync(
        join(project, LEDGER_PATH),
        JSON.stringify({
          schemaVersion: 1,
          packs: [{ name: "harness-extras", cliVersion: version }],
        }),
      );
      update(old, true);
      expect(planned(GATE).action).not.toBe("delete");
      const next = parseLock(readStaged(project, "lock-next.json"));
      expect(next.files.find((file) => file.path === GATE)).toMatchObject({
        source: "pack:harness-extras",
      });
      expect(registers(finalSettings(), GATE)).toBe(true);
    });

    it("is deleted with its registration when unedited and the pack is absent", () => {
      const old = oldProject(version);
      update(old);
      expect(planned(GATE)).toMatchObject({
        action: "delete",
        default: "apply",
      });
      expect(registers(finalSettings(), GATE)).toBe(false);
    });

    it("stays registered when edited", () => {
      const old = oldProject(version);
      writeFileSync(join(project, GATE), `${gateText}// mine\n`);
      update(old);
      expect(planned(GATE).action).not.toBe("delete");
      expect(registers(finalSettings(), GATE)).toBe(true);
    });
  });

  it("keeps every guard in an adopted project, where settings.json is only reviewed, and says so", () => {
    const old = oldProject(version);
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
    update(old, true);
    for (const path of [...GUARD_PATHS, ...HELPER_PATHS])
      expect(planned(path).action).not.toBe("delete");
    expect(plan().plugin.removes.hooks).toEqual([]);
    expect(plan().plugin.keeps.hooks.map((hook) => hook.path)).toEqual(
      expect.arrayContaining(GUARD_PATHS),
    );
    expect(plan().plugin.keeps.hooks[0]?.reason).toBe(
      ".claude/settings.json could not drop its registration",
    );
    expect(output().replace(/\s+/g, " ")).toContain(STAY_NOTE);
    expect(planned(SETTINGS).action).toBe("review");
  });

  it("is already up to date on a second run after applying, and stages the removal once the plugin is confirmed", () => {
    const old = oldProject(version);
    update(old);
    const first = replayApply.planApply(readPlan(project), "defaults");
    expect(first.problems).toEqual([]);
    const applied = applyStaged(project, {
      ops: first.ops,
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(applied.problems).toEqual([]);

    lines.length = 0;
    update({ version, history: old.history });
    expect(output()).toContain("already up to date");

    lines.length = 0;
    update({ version, history: old.history }, true);
    expect(output()).not.toContain("already up to date");
    for (const path of GUARD_PATHS) {
      expect(planned(path)).toMatchObject({
        action: "delete",
        default: "apply",
      });
    }
    expect(registers(finalSettings(), GUARD_PATHS[0] ?? "")).toBe(false);
  });
});
