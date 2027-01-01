// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `planPluginCopies`: which guard hooks, helpers and `/customize` copies an
 * update keeps and which it removes, and the settings helpers that drop or
 * detect their registrations.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DECISION_GATE_HOOK_PATH,
  GUARD_HELPERS,
  GUARD_HOOKS,
  planPluginCopies,
  registersHook,
  stripHookRegistrations,
} from "../src/plugin-copies.js";
import type { PluginCopies } from "../src/plugin-copies.js";
import type { Lock, LockFile } from "../src/lock.js";
import type { LedgerEntry } from "../src/pack-installation.js";
import {
  CORE_GUARD_NAMES,
  GUARD_NAMES,
  HELPERS,
  PAYLOAD_HOOKS,
  SKILL_DIR,
  guardPath,
  legacyCopies,
  legacyRecords,
  lockOf,
  payloadText,
  record,
  skillFiles,
  writeText,
} from "./update-plugin-fixtures.js";

const NOT_CONFIRMED = "the groundwork plugin is not confirmed as installed";
const EDITED = "edited since it was installed";
const ALL_GUARD_PATHS = GUARD_NAMES.map(guardPath).sort();
const HELPER_PATHS = HELPERS.map((helper) => helper.path).sort();
const SETTINGS_LOCAL = ".claude/settings.local.json";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "plugin-copies-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes `copies` into the project and returns a lock that records them. */
function project(
  copies: ReadonlyMap<string, string>,
  extra: { skip?: string[]; records?: LockFile[] } = {},
): Lock {
  for (const [path, text] of copies) writeText(dir, path, text);
  return lockOf(extra.records ?? legacyRecords(copies), extra.skip);
}

function plan(
  lock: Lock | undefined,
  options: {
    confirmed?: boolean;
    ledger?: LedgerEntry[];
    keepHooks?: boolean;
  } = {},
): PluginCopies {
  return planPluginCopies({
    targetDir: dir,
    lock,
    ledger: options.ledger ?? [],
    confirmed: options.confirmed ?? true,
    ...(options.keepHooks === undefined
      ? {}
      : { keepHooks: options.keepHooks }),
    pluginHooksDir: PAYLOAD_HOOKS,
  });
}

const keptPaths = (copies: PluginCopies): string[] =>
  copies.keptHooks.map((hook) => hook.path);

describe("the guard and helper tables", () => {
  it("lists the nine guards", () => {
    expect([...GUARD_HOOKS].sort()).toEqual([...GUARD_NAMES].sort());
  });

  it("maps each helper to the project path and the payload file it comes from", () => {
    expect(
      [...GUARD_HELPERS].sort((a, b) => a.path.localeCompare(b.path)),
    ).toEqual([...HELPERS].sort((a, b) => a.path.localeCompare(b.path)));
  });

  it("names the decision gate's path", () => {
    expect(DECISION_GATE_HOOK_PATH).toBe(
      ".claude/hooks/inject-decision-gate.mjs",
    );
  });
});

describe("planPluginCopies: guards and helpers", () => {
  it("removes every unedited, recorded copy once the plugin is confirmed, guards then helpers", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    const copies = plan(lock);
    expect(copies.confirmed).toBe(true);
    expect(copies.removedHooks).toEqual([...ALL_GUARD_PATHS, ...HELPER_PATHS]);
    expect(copies.keptHooks).toEqual([]);
    expect(copies.keptHelpers).toEqual([]);
    expect(copies.removesSkill).toBe(true);
    expect(copies.keptSkill).toBeUndefined();
  });

  it("keeps every guard, helper and the skill, unrefreshed-by-removal, when the plugin is not confirmed", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    const copies = plan(lock, { confirmed: false });
    expect(copies.confirmed).toBe(false);
    expect(copies.removedHooks).toEqual([]);
    expect(copies.keptHooks).toEqual(
      ALL_GUARD_PATHS.map((path) => ({
        path,
        source: "core",
        reason: NOT_CONFIRMED,
      })),
    );
    expect(copies.keptHelpers).toEqual(HELPER_PATHS);
    expect(copies.removesSkill).toBe(false);
    expect(copies.keptSkill).toBe(NOT_CONFIRMED);
  });

  it("neither keeps nor removes a guard the project does not have", () => {
    const lock = project(legacyCopies());
    const missing = guardPath("guard-readonly-bash.mjs");
    for (const confirmed of [true, false]) {
      const copies = plan(lock, { confirmed });
      expect(copies.removedHooks).not.toContain(missing);
      expect(keptPaths(copies)).not.toContain(missing);
    }
  });

  it("with no lock at all, keeps every present guard as not recorded", () => {
    project(legacyCopies());
    const copies = plan(undefined);
    expect(copies.keptHooks.map((hook) => hook.reason)).toEqual(
      CORE_GUARD_NAMES.map(
        () => "not recorded in .groundwork/groundwork.lock.json",
      ),
    );
    expect(copies.keptHooks.every((hook) => hook.source === "core")).toBe(true);
    expect(copies.removedHooks).toEqual([]);
  });

  it("sorts kept guards by path", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    const paths = keptPaths(plan(lock, { confirmed: false }));
    expect(paths).toEqual([...paths].sort());
  });

  /** A guard that is not removable for one reason, the rest unedited. */
  const GUARD = "guard-js-extension.mjs";
  const PATH = guardPath(GUARD);
  const text = payloadText(GUARD);
  const recordAs = (
    source: string,
    status: LockFile["status"] = "installed",
  ): LockFile[] =>
    legacyRecords(legacyCopies()).map((file) =>
      file.path === PATH ? record(PATH, text, source, status) : file,
    );

  it.each([
    {
      name: "the plugin is not confirmed",
      confirmed: false,
      reason: NOT_CONFIRMED,
      source: "core",
      setup: (): Lock => project(legacyCopies()),
    },
    {
      name: "the lock has no record and no pack lists it",
      reason: "not recorded in .groundwork/groundwork.lock.json",
      source: "core",
      setup: (): Lock =>
        project(legacyCopies(), {
          records: recordAs("core").filter((file) => file.path !== PATH),
        }),
    },
    {
      name: "a pack's ledger entry lists it and the lock has no record",
      ledger: [
        { name: "harness-extras", files: [PATH] },
      ] satisfies LedgerEntry[],
      reason: 'installed by pack "harness-extras"',
      source: "pack:harness-extras",
      setup: (): Lock =>
        project(legacyCopies(), {
          records: recordAs("core").filter((file) => file.path !== PATH),
        }),
    },
    {
      name: "the lock records it as a pack's",
      reason: 'installed by pack "harness-extras"',
      source: "pack:harness-extras",
      setup: (): Lock =>
        project(legacyCopies(), { records: recordAs("pack:harness-extras") }),
    },
    {
      name: "its bytes differ from the recorded hash",
      reason: EDITED,
      source: "core",
      setup: (): Lock => {
        const lock = project(legacyCopies());
        writeText(dir, PATH, `${text}// mine\n`);
        return lock;
      },
    },
    {
      name: "its lock status is not installed",
      reason: EDITED,
      source: "core",
      setup: (): Lock =>
        project(legacyCopies(), { records: recordAs("core", "kept") }),
    },
    {
      name: "the lock skips it",
      reason: "the lock skips it",
      source: "core",
      setup: (): Lock => project(legacyCopies(), { skip: [PATH] }),
    },
    {
      name: "settings.local.json registers it",
      reason: ".claude/settings.local.json registers it",
      source: "core",
      setup: (): Lock => {
        const lock = project(legacyCopies());
        writeText(
          dir,
          SETTINGS_LOCAL,
          JSON.stringify({
            hooks: {
              PreToolUse: [
                {
                  matcher: "Write",
                  hooks: [{ type: "command", command: "node", args: [PATH] }],
                },
              ],
            },
          }),
        );
        return lock;
      },
    },
    {
      name: "settings.json cannot drop its registration",
      keepHooks: true,
      reason: ".claude/settings.json could not drop its registration",
      source: "core",
      setup: (): Lock => project(legacyCopies()),
    },
  ])(
    "keeps a guard when $name",
    ({ setup, reason, source, confirmed, ledger, keepHooks }) => {
      const lock = setup();
      const copies = plan(lock, {
        ...(confirmed === undefined ? {} : { confirmed }),
        ...(ledger === undefined ? {} : { ledger }),
        ...(keepHooks === undefined ? {} : { keepHooks }),
      });
      expect(copies.keptHooks).toContainEqual({ path: PATH, source, reason });
      expect(copies.removedHooks).not.toContain(PATH);
    },
  );

  describe("a settings.local.json the CLI cannot check", () => {
    const COULD_NOT = ".claude/settings.local.json could not be checked (";

    it.each([
      [
        "a symlink",
        (): void => {
          writeText(dir, ".claude/real-local.json", "{}");
          symlinkSync("real-local.json", join(dir, SETTINGS_LOCAL));
        },
      ],
      [
        "a directory",
        (): void => {
          mkdirSync(join(dir, SETTINGS_LOCAL), { recursive: true });
        },
      ],
      [
        "invalid UTF-8",
        (): void => {
          writeFileSync(
            join(dir, SETTINGS_LOCAL),
            Buffer.from([0x7b, 0xff, 0x7d]),
          );
        },
      ],
      [
        "invalid JSON",
        (): void => {
          writeText(dir, SETTINGS_LOCAL, "{nope");
        },
      ],
      [
        "JSON that is not an object",
        (): void => {
          writeText(dir, SETTINGS_LOCAL, "[1]");
        },
      ],
    ])(
      "keeps every guard and the helpers they need when it is %s, without an absolute path in the reason",
      (_name, setup) => {
        const lock = project(legacyCopies({ guards: GUARD_NAMES }));
        setup();
        const copies = plan(lock);
        expect(copies.removedHooks).toEqual([]);
        expect(keptPaths(copies)).toEqual(ALL_GUARD_PATHS);
        expect(copies.keptHelpers).toEqual(HELPER_PATHS);
        for (const hook of copies.keptHooks) {
          expect(hook.reason.startsWith(COULD_NOT), hook.reason).toBe(true);
          expect(hook.reason.endsWith(")")).toBe(true);
          expect(hook.reason).not.toContain(dir);
        }
        // /customize removal is not affected.
        expect(copies.removesSkill).toBe(true);
      },
    );

    it("does not follow a symlink: a hook named only in its target is still kept", () => {
      const lock = project(legacyCopies());
      writeText(dir, ".claude/real-local.json", "{}");
      symlinkSync("real-local.json", join(dir, SETTINGS_LOCAL));
      expect(
        plan(lock).keptHooks.find((hook) => hook.path === PATH)?.reason,
      ).toMatch(/^\.claude\/settings\.local\.json could not be checked \(/u);
    });

    it.each([
      ["is absent", (): void => undefined],
      [
        "is valid and names no hook",
        (): void => {
          writeText(dir, SETTINGS_LOCAL, JSON.stringify({ permissions: {} }));
        },
      ],
    ])("behaves as before when it %s", (_name, setup) => {
      const lock = project(legacyCopies());
      setup();
      const copies = plan(lock);
      expect(copies.removedHooks).toContain(PATH);
      expect(keptPaths(copies)).not.toContain(PATH);
    });
  });

  it("matches a hook path in settings.local.json written with backslashes", () => {
    const lock = project(legacyCopies());
    writeText(
      dir,
      SETTINGS_LOCAL,
      JSON.stringify({ command: `node .claude\\hooks\\${GUARD}` }),
    );
    const copies = plan(lock);
    expect(copies.keptHooks.find((hook) => hook.path === PATH)?.reason).toBe(
      ".claude/settings.local.json registers it",
    );
    expect(copies.removedHooks).not.toContain(PATH);
  });

  it("registersHook and stripHookRegistrations read a backslash path as a slash path", () => {
    const settings = JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Write",
            hooks: [
              { type: "command", command: `node .claude\\hooks\\${GUARD}` },
            ],
          },
        ],
      },
    });
    expect(registersHook(settings, PATH)).toBe(true);
    const stripped = JSON.parse(
      stripHookRegistrations(settings, new Set([PATH])),
    ) as Record<string, unknown>;
    expect(stripped["hooks"]).toBeUndefined();
  });

  it("keeps a path the ledger says a pack owns, even when the lock records it as unedited core", () => {
    const lock = project(legacyCopies());
    const copies = plan(lock, {
      ledger: [{ name: "harness-extras", files: [PATH] }],
    });
    expect(copies.keptHooks.find((hook) => hook.path === PATH)).toMatchObject({
      reason: 'installed by pack "harness-extras"',
    });
    expect(copies.removedHooks).not.toContain(PATH);
  });

  it("removes the other guards while one is kept", () => {
    const lock = project(legacyCopies(), { skip: [PATH] });
    const copies = plan(lock);
    expect(copies.removedHooks).toEqual(
      expect.arrayContaining(
        CORE_GUARD_NAMES.filter((name) => name !== GUARD).map(guardPath),
      ),
    );
    expect(copies.removedHooks).not.toContain(PATH);
  });

  it("reports the first reason that applies: unconfirmed beats edited", () => {
    const lock = project(legacyCopies());
    writeText(dir, PATH, `${text}// mine\n`);
    expect(
      plan(lock, { confirmed: false }).keptHooks.find(
        (hook) => hook.path === PATH,
      )?.reason,
    ).toBe(NOT_CONFIRMED);
    expect(
      plan(lock, { confirmed: true }).keptHooks.find(
        (hook) => hook.path === PATH,
      )?.reason,
    ).toBe(EDITED);
  });

  it("reports edited before the lock's skip, the skip before settings.local.json, and that before keepHooks", () => {
    const lock = project(legacyCopies(), { skip: [PATH] });
    writeText(
      dir,
      SETTINGS_LOCAL,
      JSON.stringify({ x: `.claude/hooks/${GUARD}` }),
    );
    const reason = (copies: PluginCopies): string | undefined =>
      copies.keptHooks.find((hook) => hook.path === PATH)?.reason;
    expect(reason(plan(lock, { keepHooks: true }))).toBe("the lock skips it");
    writeText(dir, PATH, `${text}// mine\n`);
    expect(reason(plan(lock, { keepHooks: true }))).toBe(EDITED);
    const unskipped = lockOf(legacyRecords(legacyCopies()));
    writeText(dir, PATH, text);
    expect(reason(plan(unskipped, { keepHooks: true }))).toBe(
      ".claude/settings.local.json registers it",
    );
    rmSync(join(dir, SETTINGS_LOCAL));
    expect(reason(plan(unskipped, { keepHooks: true }))).toBe(
      ".claude/settings.json could not drop its registration",
    );
  });

  it("ignores a settings.local.json that names a different hook", () => {
    const lock = project(legacyCopies());
    writeText(
      dir,
      SETTINGS_LOCAL,
      JSON.stringify({ x: ".claude/hooks/guard-js-extension.mjs.bak" }),
    );
    expect(plan(lock).removedHooks).toContain(PATH);
  });

  it("keeps a guard that is a symlink, without following it", () => {
    const lock = project(legacyCopies());
    rmSync(join(dir, PATH));
    writeFileSync(join(dir, "elsewhere.mjs"), text);
    symlinkSync(join(dir, "elsewhere.mjs"), join(dir, PATH));
    const copies = plan(lock);
    expect(keptPaths(copies)).toContain(PATH);
    expect(copies.removedHooks).not.toContain(PATH);
  });

  it("keeps a guard that is a directory", () => {
    const lock = project(legacyCopies());
    rmSync(join(dir, PATH));
    mkdirSync(join(dir, PATH));
    const copies = plan(lock);
    expect(keptPaths(copies)).toContain(PATH);
    expect(copies.removedHooks).not.toContain(PATH);
  });
});

describe("planPluginCopies: helpers", () => {
  const HUB = "guard-hub-src-writes.mjs";
  const ROSTER = ".claude/hooks/lib/agent-roster.mjs";
  const CONTEXT = ".claude/hooks/lib/hook-context.mjs";
  const SIGNED = "bin/lib/signed-range.mjs";

  it("keeps the helpers a kept guard imports, and removes the rest", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    // guard-hub-src-writes imports agent-roster and hook-context.
    const copies = plan(lock, { keepHooks: false });
    expect(copies.keptHelpers).toEqual([]);
    writeText(dir, guardPath(HUB), `${payloadText(HUB)}// mine\n`);
    const kept = plan(lock);
    expect(kept.keptHelpers).toEqual([CONTEXT, ROSTER].sort());
    expect(kept.removedHooks).toContain(SIGNED);
    expect(kept.removedHooks).not.toContain(ROSTER);
    expect(kept.removedHooks).not.toContain(CONTEXT);
  });

  it("keeps a helper a kept guard needs even when the project lacks it", () => {
    const copies = legacyCopies({ guards: [HUB] });
    copies.delete(ROSTER);
    copies.delete(CONTEXT);
    const lock = project(copies, {
      records: legacyRecords(copies),
    });
    writeText(dir, guardPath(HUB), `${payloadText(HUB)}// mine\n`);
    expect(plan(lock).keptHelpers).toEqual([CONTEXT, ROSTER].sort());
  });

  it("does not add a helper no kept guard needs when the project lacks it", () => {
    const copies = legacyCopies({ guards: ["guard-js-extension.mjs"] });
    copies.delete(SIGNED);
    const lock = project(copies, { records: legacyRecords(copies) });
    writeText(
      dir,
      guardPath("guard-js-extension.mjs"),
      `${payloadText("guard-js-extension.mjs")}// mine\n`,
    );
    const result = plan(lock);
    expect(result.keptHelpers).toEqual([CONTEXT]);
    expect(result.removedHooks).not.toContain(SIGNED);
  });

  it("follows imports transitively through a helper", () => {
    const payload = join(dir, "payload");
    cpSync(PAYLOAD_HOOKS, payload, { recursive: true });
    writeFileSync(
      join(payload, "lib", "hook-context.mjs"),
      'import "./agent-roster.mjs";\nexport const x = 1;\n',
    );
    const lock = project(legacyCopies({ guards: ["guard-js-extension.mjs"] }));
    writeText(
      dir,
      guardPath("guard-js-extension.mjs"),
      `${payloadText("guard-js-extension.mjs")}// mine\n`,
    );
    const copies = planPluginCopies({
      targetDir: dir,
      lock,
      ledger: [],
      confirmed: true,
      pluginHooksDir: payload,
    });
    expect(copies.keptHelpers).toEqual([CONTEXT, ROSTER].sort());
    expect(copies.removedHooks).toContain(SIGNED);
  });

  it("keeps a helper that is itself edited, even when no guard needs it", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    writeText(dir, SIGNED, `${payloadText("lib/signed-range.mjs")}// mine\n`);
    const copies = plan(lock);
    expect(copies.keptHelpers).toEqual([SIGNED]);
    expect(copies.removedHooks).not.toContain(SIGNED);
  });

  it("keeps a helper another project script under bin/ names by its base name", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    writeText(dir, "bin/own-tool.mjs", 'import "./lib/signed-range.mjs";\n');
    const copies = plan(lock);
    expect(copies.keptHelpers).toEqual([SIGNED]);
  });

  it("keeps a helper a hook of the project names, and ignores a naming file that is itself removed", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    // Every unedited guard that names hook-context.mjs is removed, so none keeps it.
    expect(plan(lock).keptHelpers).toEqual([]);
    writeText(
      dir,
      ".claude/hooks/own-hook.mjs",
      'import "./lib/agent-roster.mjs";\n',
    );
    expect(plan(lock).keptHelpers).toEqual([ROSTER]);
  });

  it("does not let a non-script file keep a helper", () => {
    const lock = project(legacyCopies({ guards: GUARD_NAMES }));
    writeText(dir, "bin/notes.md", "uses signed-range.mjs\n");
    expect(plan(lock).keptHelpers).toEqual([]);
  });
});

describe("planPluginCopies: project scripts that may use a copy (Group V)", () => {
  const JS_EXT = "guard-js-extension.mjs";
  const JS_PATH = guardPath(JS_EXT);
  const CONTEXT = ".claude/hooks/lib/hook-context.mjs";
  const ROSTER = ".claude/hooks/lib/agent-roster.mjs";
  const isRoot = process.getuid?.() === 0;
  const root = join(import.meta.dirname, "../../..");
  const reasonOf = (copies: PluginCopies, path: string): string | undefined =>
    copies.keptHooks.find((hook) => hook.path === path)?.reason;

  it("walks .claude/hooks recursively: a script in a subdirectory keeps the helper it names", () => {
    const lock = project(legacyCopies());
    writeText(
      dir,
      ".claude/hooks/team/x.mjs",
      'import "../lib/agent-roster.mjs";\n',
    );
    expect(plan(lock).keptHelpers).toEqual([ROSTER]);
  });

  it("treats an absent bin/ as a complete scan", () => {
    const lock = project(legacyCopies());
    const copies = plan(lock);
    expect(copies.keptHooks).toEqual([]);
    expect(copies.removedHooks).toEqual(expect.arrayContaining([JS_PATH]));
  });

  it.each([
    [
      ".claude/hooks/own.mjs",
      "a symlinked hook (that imports lib/hook-context.mjs)",
      (): void => {
        writeText(
          dir,
          "outside.mjs",
          'import "./.claude/hooks/lib/hook-context.mjs";\n',
        );
        symlinkSync(
          join(dir, "outside.mjs"),
          join(dir, ".claude/hooks/own.mjs"),
        );
      },
    ],
    [
      ".claude/hooks/team",
      "a symlinked subdirectory",
      (): void => {
        mkdirSync(join(dir, "elsewhere"));
        symlinkSync(join(dir, "elsewhere"), join(dir, ".claude/hooks/team"));
      },
    ],
    [
      "bin/x.mjs",
      "a .mjs entry that is not a regular file",
      (): void => {
        mkdirSync(join(dir, "bin/x.mjs"), { recursive: true });
      },
    ],
  ])(
    "keeps every guard and helper when the scan meets %s (%s), naming it without an absolute path",
    (path, _name, setup) => {
      const lock = project(legacyCopies());
      setup();
      const copies = plan(lock);
      expect(copies.removedHooks).toEqual([]);
      expect(copies.keptHelpers).toEqual(HELPER_PATHS);
      for (const hook of copies.keptHooks)
        expect(hook.reason).toBe(
          `${path} could not be checked, and may use it`,
        );
      expect(copies.keptHooks.map((hook) => hook.path)).toEqual(
        CORE_GUARD_NAMES.map(guardPath).sort(),
      );
      expect(copies.removesSkill).toBe(true);
    },
  );

  it.skipIf(isRoot)(
    "keeps every guard when a project script cannot be read",
    () => {
      const lock = project(legacyCopies());
      writeText(dir, "bin/tool.mjs", "export {};\n");
      chmodSync(join(dir, "bin/tool.mjs"), 0o000);
      const copies = plan(lock);
      expect(copies.removedHooks).toEqual([]);
      expect(reasonOf(copies, JS_PATH)).toBe(
        "bin/tool.mjs could not be checked, and may use it",
      );
    },
  );

  it.skipIf(isRoot)(
    "keeps a recorded guard that cannot be read as 'could not be read', not edited, and still scans completely",
    () => {
      const lock = project(legacyCopies());
      chmodSync(join(dir, JS_PATH), 0o000);
      const copies = plan(lock);
      expect(reasonOf(copies, JS_PATH)).toBe("could not be read");
      expect(copies.removedHooks).toContain(guardPath("guard-no-commonjs.mjs"));
    },
  );

  it.each([
    ["a static import", 'import "./guard-js-extension.mjs";\n'],
    ["a dynamic import", 'await import("./guard-js-extension.mjs");\n'],
    [
      "a double-quoted spawn argument",
      'spawnSync("node", [".claude/hooks/guard-js-extension.mjs"]);\n',
    ],
    [
      "a single-quoted argument",
      "run('.claude/hooks/guard-js-extension.mjs');\n",
    ],
    ["a backtick argument", "run(`.claude/hooks/guard-js-extension.mjs`);\n"],
    [
      "a path in the middle of a command string",
      'execSync("node .claude/hooks/guard-js-extension.mjs < /dev/stdin");\n',
    ],
    [
      "a path on its own line of a template literal",
      "run(`\nnode\n.claude/hooks/guard-js-extension.mjs\n`);\n",
    ],
    [
      "a path written with backslashes in JS source",
      'run(".claude\\\\hooks\\\\guard-js-extension.mjs");\n',
    ],
    [
      "code after a line that closes a block comment",
      '/*\n * note\n*/ run(".claude/hooks/guard-js-extension.mjs");\n',
    ],
  ])(
    "keeps a guard a project script uses by %s, with its helpers",
    (_name, source) => {
      const lock = project(legacyCopies());
      writeText(dir, ".claude/hooks/wrapper.mjs", source);
      const copies = plan(lock);
      expect(reasonOf(copies, JS_PATH)).toBe(
        ".claude/hooks/wrapper.mjs uses it",
      );
      expect(copies.keptHooks).toHaveLength(1);
      expect(copies.keptHelpers).toContain(CONTEXT);
      expect(copies.removedHooks).toContain(guardPath("guard-no-commonjs.mjs"));
      expect(copies.removesSkill).toBe(true);
    },
  );

  it("does not keep a guard for a full path inside a // line or a * line of a comment", () => {
    const lock = project(legacyCopies());
    writeText(
      dir,
      ".claude/hooks/own.mjs",
      "// runs .claude/hooks/guard-js-extension.mjs\n/*\n * see .claude/hooks/guard-js-extension.mjs\n */\n",
    );
    expect(plan(lock).keptHooks).toEqual([]);
  });

  it("does not keep a guard for a comment or a mid-message mention", () => {
    const lock = project(legacyCopies());
    writeText(
      dir,
      ".claude/hooks/own.mjs",
      '// see guard-js-extension.mjs\nconsole.log("run guard-js-extension.mjs first");\n',
    );
    expect(plan(lock).keptHooks).toEqual([]);
  });

  it.each([
    "templates/core/.claude/hooks/post-edit-verify.mjs",
    "templates/core/.claude/hooks/lib/protected-paths.mjs",
    "templates/packs/harness-extras/files/.claude/hooks/inject-decision-gate.mjs",
  ])("does not keep a guard for the shipped %s", (shipped) => {
    const lock = project(legacyCopies());
    const target = shipped.slice(shipped.indexOf(".claude/hooks/"));
    writeText(dir, target, readFileSync(join(root, shipped), "utf8"));
    expect(plan(lock).keptHooks).toEqual([]);
  });

  it("follows a wrapper chain: a kept edited guard that imports another guard keeps it", () => {
    const lock = project(legacyCopies());
    writeText(
      dir,
      JS_PATH,
      `${payloadText(JS_EXT)}import "./guard-no-commonjs.mjs";\n`,
    );
    const copies = plan(lock);
    expect(reasonOf(copies, JS_PATH)).toBe("edited since it was installed");
    expect(reasonOf(copies, guardPath("guard-no-commonjs.mjs"))).toBe(
      `${JS_PATH} uses it`,
    );
  });

  it("copes with a settings.local.json holding an array of 200,000 entries", () => {
    const lock = project(legacyCopies());
    writeText(
      dir,
      SETTINGS_LOCAL,
      JSON.stringify({ list: Array<string>(200_000).fill("x") }),
    );
    expect(() => plan(lock)).not.toThrow();
    expect(plan(lock).removedHooks).toContain(JS_PATH);
  });
});

describe("planPluginCopies: the /customize skill", () => {
  const FILES = Object.keys(skillFiles());
  const SKILL_MD = `${SKILL_DIR}/SKILL.md`;

  it("is neither kept nor removed when SKILL.md is absent", () => {
    const copies = legacyCopies();
    copies.delete(SKILL_MD);
    const lock = project(copies, { records: legacyRecords(copies) });
    const result = plan(lock);
    expect(result.removesSkill).toBe(false);
    expect(result.keptSkill).toBeUndefined();
  });

  it("is removed whole when every file is recorded, installed and unedited", () => {
    const result = plan(project(legacyCopies()));
    expect(result.removesSkill).toBe(true);
    expect(result.keptSkill).toBeUndefined();
  });

  it.each(FILES)(
    "is kept whole, with its reason, when %s was edited",
    (file) => {
      const lock = project(legacyCopies());
      writeText(dir, file, `${skillFiles()[file] ?? ""}// mine\n`);
      const result = plan(lock);
      expect(result.removesSkill).toBe(false);
      expect(result.keptSkill).toBe(EDITED);
    },
  );

  it("is kept whole when one file is not recorded", () => {
    const copies = legacyCopies();
    const lock = project(copies, {
      records: legacyRecords(copies).filter((file) => file.path !== SKILL_MD),
    });
    const result = plan(lock);
    expect(result.removesSkill).toBe(false);
    expect(result.keptSkill).toBe(
      "not recorded in .groundwork/groundwork.lock.json",
    );
  });

  it("is kept whole when the lock skips one file", () => {
    const lock = project(legacyCopies(), { skip: [SKILL_MD] });
    const result = plan(lock);
    expect(result.removesSkill).toBe(false);
    expect(result.keptSkill).toBe("the lock skips it");
  });

  it("is kept whole when a file is recorded as a core file, not the skill's", () => {
    const copies = legacyCopies();
    const lock = project(copies, {
      records: legacyRecords(copies).map((file) =>
        file.path === SKILL_MD
          ? record(SKILL_MD, copies.get(SKILL_MD) ?? "", "core")
          : file,
      ),
    });
    expect(plan(lock).removesSkill).toBe(false);
  });

  it("is removed even when a payload file the project never had is absent", () => {
    const copies = legacyCopies();
    const other = FILES.find((file) => file !== SKILL_MD);
    if (other === undefined) throw new Error("fixture: a one-file skill");
    copies.delete(other);
    const lock = project(copies, { records: legacyRecords(copies) });
    expect(plan(lock).removesSkill).toBe(true);
  });

  it("is removed although the owner added a file of their own beside it", () => {
    const lock = project(legacyCopies());
    writeText(dir, `${SKILL_DIR}/own-notes.md`, "mine\n");
    expect(plan(lock).removesSkill).toBe(true);
  });

  it("does not depend on keepHooks, which concerns hooks only", () => {
    const lock = project(legacyCopies());
    const result = plan(lock, { keepHooks: true });
    expect(result.removesSkill).toBe(true);
    expect(result.keptSkill).toBeUndefined();
  });
});

describe("planPluginCopies: the decision gate", () => {
  const GATE = DECISION_GATE_HOOK_PATH;
  const gateText = "// the gate\n";
  const gateLock = (
    source = "core",
    status: LockFile["status"] = "installed",
    text = gateText,
  ): Lock => lockOf([record(GATE, text, source, status)]);
  const gated = (
    lock: Lock | undefined,
    ledger: LedgerEntry[] = [],
    confirmed = false,
  ): boolean => plan(lock, { ledger, confirmed }).keepsDecisionGate;

  it("is kept when an edited core copy is present", () => {
    writeText(dir, GATE, `${gateText}// mine\n`);
    expect(gated(gateLock())).toBe(true);
  });

  it("is kept when the lock's status is not installed", () => {
    writeText(dir, GATE, gateText);
    expect(gated(gateLock("core", "kept"))).toBe(true);
  });

  it("is not kept when the copy is unedited", () => {
    writeText(dir, GATE, gateText);
    expect(gated(gateLock())).toBe(false);
  });

  it("is not kept when the file is absent", () => {
    expect(gated(gateLock())).toBe(false);
  });

  it("is not kept when the lock does not record it as core", () => {
    writeText(dir, GATE, `${gateText}// mine\n`);
    expect(gated(gateLock("pack:harness-extras"))).toBe(false);
    expect(gated(undefined)).toBe(false);
  });

  it("is not kept when harness-extras is in the ledger", () => {
    writeText(dir, GATE, `${gateText}// mine\n`);
    expect(gated(gateLock(), [{ name: "harness-extras" }])).toBe(false);
  });

  it("is kept for another pack in the ledger", () => {
    writeText(dir, GATE, `${gateText}// mine\n`);
    expect(gated(gateLock(), [{ name: "quality" }])).toBe(true);
  });

  it.each([true, false])("is decided the same when confirmed is %s", (c) => {
    writeText(dir, GATE, `${gateText}// mine\n`);
    expect(gated(gateLock(), [], c)).toBe(true);
  });
});

describe("planPluginCopies: a harness-extras guard", () => {
  const RO = guardPath("guard-readonly-bash.mjs");

  it("stays, with the pack as its source, when the lock records it as the pack's", () => {
    const copies = legacyCopies({ guards: ["guard-readonly-bash.mjs"] });
    const lock = project(copies, {
      records: legacyRecords(copies).map((file) =>
        file.path === RO ? { ...file, source: "pack:harness-extras" } : file,
      ),
    });
    const result = plan(lock);
    expect(result.keptHooks).toEqual([
      {
        path: RO,
        source: "pack:harness-extras",
        reason: 'installed by pack "harness-extras"',
      },
    ]);
  });
});

describe("stripHookRegistrations and registersHook", () => {
  const A = ".claude/hooks/guard-js-extension.mjs";
  const B = ".claude/hooks/guard-no-commonjs.mjs";
  const handler = (path: string, extra: object = {}): object => ({
    type: "command",
    command: "node",
    args: [`\${CLAUDE_PROJECT_DIR}/${path}`],
    timeout: 30,
    ...extra,
  });
  const text = (value: unknown): string =>
    `${JSON.stringify(value, null, 2)}\n`;
  const parse = (out: string): Record<string, unknown> =>
    JSON.parse(out) as Record<string, unknown>;

  it("drops a handler named by an args string, and the emptied group, event and hooks", () => {
    const settings = {
      attribution: { sessionUrl: false },
      hooks: {
        PreToolUse: [{ matcher: "Write|Edit", hooks: [handler(A)] }],
      },
    };
    const out = stripHookRegistrations(text(settings), new Set([A]));
    expect(parse(out)).toEqual({ attribution: { sessionUrl: false } });
    expect(Object.hasOwn(parse(out), "hooks")).toBe(false);
  });

  it("drops a handler named by its command string", () => {
    const settings = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Write",
            hooks: [
              { type: "command", command: `node "$DIR/${A}"` },
              handler(B),
            ],
          },
        ],
      },
    };
    const out = parse(stripHookRegistrations(text(settings), new Set([A])));
    expect(out).toEqual({
      hooks: { PreToolUse: [{ matcher: "Write", hooks: [handler(B)] }] },
    });
  });

  it("keeps the other handlers of a group, the other groups and the other events", () => {
    const settings = {
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [handler(A), handler(B)] },
          { matcher: "Write", hooks: [handler(A)] },
        ],
        PostToolUse: [
          { hooks: [handler(".claude/hooks/post-edit-verify.mjs")] },
        ],
      },
    };
    const out = parse(stripHookRegistrations(text(settings), new Set([A])));
    expect(out).toEqual({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [handler(B)] }],
        PostToolUse: [
          { hooks: [handler(".claude/hooks/post-edit-verify.mjs")] },
        ],
      },
    });
  });

  it("matches a whole path segment: a longer file name is not the hook", () => {
    const settings = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Write",
            hooks: [handler(`${A}.bak`), handler(`${A}x`), handler(A)],
          },
        ],
      },
    };
    const out = parse(stripHookRegistrations(text(settings), new Set([A])));
    expect(out).toEqual({
      hooks: {
        PreToolUse: [
          { matcher: "Write", hooks: [handler(`${A}.bak`), handler(`${A}x`)] },
        ],
      },
    });
  });

  it("ignores a hook that is not in the removed set", () => {
    const original = text({ hooks: { PreToolUse: [{ hooks: [handler(B)] }] } });
    expect(stripHookRegistrations(original, new Set([A]))).toBe(original);
  });

  it("returns unchanged text as it came, formatting and all", () => {
    const compact = JSON.stringify({ hooks: { PreToolUse: [] }, a: 1 });
    expect(stripHookRegistrations(compact, new Set([A]))).toBe(compact);
    expect(stripHookRegistrations(compact, new Set())).toBe(compact);
  });

  it("prints what it changed as two-space JSON with one trailing newline", () => {
    const compact = JSON.stringify({
      z: 1,
      hooks: { PreToolUse: [{ hooks: [handler(A), handler(B)] }] },
    });
    const out = stripHookRegistrations(compact, new Set([A]));
    expect(out).toBe(
      `${JSON.stringify(
        { z: 1, hooks: { PreToolUse: [{ hooks: [handler(B)] }] } },
        null,
        2,
      )}\n`,
    );
  });

  it.each(["not json", "[1, 2]", "null", '"text"', "42", ""])(
    "returns %j unchanged, as it is not a JSON object",
    (original) => {
      expect(stripHookRegistrations(original, new Set([A]))).toBe(original);
    },
  );

  describe("with a base", () => {
    const base = text({
      hooks: { PreToolUse: [{ matcher: "Write", hooks: [handler(A)] }] },
    });

    it("drops a handler the base has unchanged", () => {
      expect(stripHookRegistrations(base, new Set([A]), base)).toBe(text({}));
    });

    it("keeps an owner's customised registration", () => {
      const ours = text({
        hooks: {
          PreToolUse: [
            { matcher: "Write", hooks: [handler(A, { timeout: 5 })] },
          ],
        },
      });
      expect(stripHookRegistrations(ours, new Set([A]), base)).toBe(ours);
    });

    it("keeps a registration under a matcher the base does not have it under", () => {
      const ours = text({
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [handler(A)] }] },
      });
      expect(stripHookRegistrations(ours, new Set([A]), base)).toBe(ours);
    });

    it("keeps a registration under an event the base does not have it under", () => {
      const ours = text({
        hooks: { PostToolUse: [{ matcher: "Write", hooks: [handler(A)] }] },
      });
      expect(stripHookRegistrations(ours, new Set([A]), base)).toBe(ours);
    });

    it("drops the base-equal handler and keeps the customised one in one file", () => {
      const ours = text({
        hooks: {
          PreToolUse: [
            {
              matcher: "Write",
              hooks: [handler(A), handler(A, { timeout: 5 })],
            },
          ],
        },
      });
      expect(parse(stripHookRegistrations(ours, new Set([A]), base))).toEqual({
        hooks: {
          PreToolUse: [
            { matcher: "Write", hooks: [handler(A, { timeout: 5 })] },
          ],
        },
      });
    });

    it("drops every handler when no base is given, customised or not", () => {
      const ours = text({
        hooks: {
          PreToolUse: [
            { matcher: "Write", hooks: [handler(A, { timeout: 5 })] },
          ],
        },
      });
      expect(parse(stripHookRegistrations(ours, new Set([A])))).toEqual({});
    });

    it("treats a base that is not a JSON object as having no handler", () => {
      expect(stripHookRegistrations(base, new Set([A]), "not json")).toBe(base);
    });
  });

  describe("registersHook", () => {
    const settings = text({
      hooks: {
        PreToolUse: [
          { matcher: "Write", hooks: [handler(A)] },
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: `node ./${B}` }],
          },
        ],
      },
    });

    it("is true for a hook named by args or by command", () => {
      expect(registersHook(settings, A)).toBe(true);
      expect(registersHook(settings, B)).toBe(true);
    });

    it("is false for a hook the settings do not name", () => {
      expect(
        registersHook(settings, ".claude/hooks/guard-secret-writes.mjs"),
      ).toBe(false);
    });

    it("is false for a longer file name", () => {
      expect(
        registersHook(
          text({ hooks: { X: [{ hooks: [handler(`${A}.bak`)] }] } }),
          A,
        ),
      ).toBe(false);
    });

    it.each(["not json", "[]", "null", "{}", '{"hooks":3}'])(
      "is false for %j",
      (original) => {
        expect(registersHook(original, A)).toBe(false);
      },
    );
  });
});
