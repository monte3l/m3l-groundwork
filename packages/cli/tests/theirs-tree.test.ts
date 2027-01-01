// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `buildTheirsTree`: the project the running CLI would bootstrap, in a
 * private temp directory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { templateHistoryPath } from "../src/assets.js";
import { emitTemplate } from "../src/emit.js";
import { templatesCoreDir } from "../src/main.js";
import { installPack, loadPack } from "../src/packs.js";
import type { PluginCopies } from "../src/plugin-copies.js";
import { buildTheirsTree } from "../src/theirs-tree.js";
import { snapshotTree } from "./add-pack-fixtures.js";
import { TOKENS } from "./update-classify-fixtures.js";
import {
  CORE_GUARD_NAMES,
  GUARD_NAMES,
  HELPERS,
  SKILL_DIR,
  guardPath,
  payloadText,
  skillFiles,
} from "./update-plugin-fixtures.js";

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "theirs-tree-test-"));
  // os.tmpdir() reads TMPDIR on POSIX: the tree is built in a private dir,
  // so a leftover check cannot race other test files.
  vi.stubEnv("TMPDIR", scratch);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

function leftovers(): string[] {
  return readdirSync(scratch).filter((name) => name.startsWith("m3l-theirs-"));
}

/** A `PluginCopies` that keeps and removes nothing, with `over` applied. */
function noCopies(over: Partial<PluginCopies> = {}): PluginCopies {
  return {
    confirmed: false,
    keptHooks: [],
    keptHelpers: [],
    removedHooks: [],
    keptSkill: undefined,
    removesSkill: false,
    keepsDecisionGate: false,
    ...over,
  };
}

interface Handler {
  type: string;
  command: string;
  args: string[];
  onFailure?: string;
  timeout: number;
}
interface Group {
  matcher?: string;
  hooks: Handler[];
}
interface Settings extends Record<string, unknown> {
  hooks: Record<string, Group[]>;
}

function settingsText(dir: string): string {
  return readFileSync(join(dir, ".claude/settings.json"), "utf8");
}
function settingsOf(dir: string): Settings {
  return JSON.parse(settingsText(dir)) as Settings;
}

/** 1.11.0's core `PreToolUse`, from the committed template history. */
function core1110PreToolUse(): Group[] {
  const history = JSON.parse(readFileSync(templateHistoryPath(), "utf8")) as {
    versions: Record<string, { core: Record<string, string> }>;
    blobs: Record<string, string>;
  };
  const hash = history.versions["1.11.0"]?.core[".claude/settings.json"];
  const blob = hash === undefined ? undefined : history.blobs[hash];
  if (blob === undefined) throw new Error("history has no 1.11.0 settings");
  return (JSON.parse(blob) as Settings).hooks["PreToolUse"] ?? [];
}

const readonlyHandler: Handler = {
  type: "command",
  command: "node",
  args: ["${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-readonly-bash.mjs"],
  onFailure: "block",
  timeout: 30,
};

const keptGuards = (names: readonly string[], source = "core") =>
  names.map((name) => ({
    path: guardPath(name),
    source: source as `pack:${string}`,
    reason: "kept",
  }));

describe.skipIf(process.platform === "win32")("buildTheirsTree", () => {
  it.each([[[]], [["quality"]], [["quality", "statusline"]]] as string[][][])(
    "holds exactly the bytes a fresh bootstrap writes for packs %j",
    (packs) => {
      const expected = join(scratch, "expected");
      emitTemplate(templatesCoreDir(), expected, TOKENS);
      for (const name of packs) installPack(loadPack(name), expected, TOKENS);

      const theirs = buildTheirsTree({ tokens: TOKENS, packNames: packs });
      try {
        expect(theirs.dir.startsWith(join(scratch, "m3l-theirs-"))).toBe(true);
        expect(snapshotTree(theirs.dir)).toEqual(snapshotTree(expected));
        expect(theirs.missingPacks).toEqual([]);
      } finally {
        theirs.cleanup();
      }
    },
  );

  it("attributes each file to core or its pack, and none to the skill", () => {
    const theirs = buildTheirsTree({ tokens: TOKENS, packNames: ["quality"] });
    try {
      expect(theirs.sources.get("eslint.config.js")).toBe("core");
      expect(theirs.sources.get("package.json")).toBe("core");
      expect(theirs.sources.get("bin/check-file-budget.mjs")).toBe(
        "pack:quality",
      );
      expect([...theirs.sources.values()]).not.toContain("skill");
    } finally {
      theirs.cleanup();
    }
  });

  it.each([undefined, {}] as const)(
    "writes no guard, helper or /customize skill by default (copies %j)",
    (copies) => {
      const theirs = buildTheirsTree({
        tokens: TOKENS,
        packNames: [],
        ...(copies === undefined ? {} : { copies: noCopies(copies) }),
      });
      try {
        const paths = Object.keys(snapshotTree(theirs.dir));
        expect(paths.filter((path) => path.includes("/hooks/guard-"))).toEqual(
          [],
        );
        expect(paths.filter((path) => path.startsWith(SKILL_DIR))).toEqual([]);
        for (const helper of HELPERS) expect(paths).not.toContain(helper.path);
        expect(settingsOf(theirs.dir).hooks).not.toHaveProperty("PreToolUse");
        expect(theirs.sources.has(`${SKILL_DIR}/SKILL.md`)).toBe(false);
      } finally {
        theirs.cleanup();
      }
    },
  );

  it("names the groundwork plugin in the baseline settings", () => {
    const theirs = buildTheirsTree({ tokens: TOKENS, packNames: [] });
    try {
      const settings = settingsOf(theirs.dir);
      expect(settings["enabledPlugins"]).toEqual({
        "groundwork@monte3l": true,
      });
      expect(settings["extraKnownMarketplaces"]).toEqual({
        monte3l: { source: { source: "github", repo: "monte3l/m3l-plugins" } },
      });
    } finally {
      theirs.cleanup();
    }
  });

  it("ignores what an update removes: removedHooks and removesSkill write nothing", () => {
    const copies = noCopies({
      removedHooks: GUARD_NAMES.map(guardPath),
      removesSkill: true,
      confirmed: true,
    });
    const plain = buildTheirsTree({ tokens: TOKENS, packNames: [] });
    const theirs = buildTheirsTree({ tokens: TOKENS, packNames: [], copies });
    try {
      expect(snapshotTree(theirs.dir)).toEqual(snapshotTree(plain.dir));
    } finally {
      plain.cleanup();
      theirs.cleanup();
    }
  });

  it("merges pack wiring into the three JSON files", () => {
    const plain = buildTheirsTree({ tokens: TOKENS, packNames: [] });
    const withPack = buildTheirsTree({
      tokens: TOKENS,
      packNames: ["quality"],
    });
    try {
      const wiring = "bin/lib/verify-steps.packs.json";
      expect(snapshotTree(withPack.dir)[wiring]).not.toBe(
        snapshotTree(plain.dir)[wiring],
      );
    } finally {
      plain.cleanup();
      withPack.cleanup();
    }
  });

  it("reports a pack the CLI no longer ships instead of throwing", () => {
    const theirs = buildTheirsTree({
      tokens: TOKENS,
      packNames: ["quality", "long-gone-pack"],
    });
    try {
      expect(theirs.missingPacks).toEqual(["long-gone-pack"]);
      expect(theirs.sources.get("bin/check-file-budget.mjs")).toBe(
        "pack:quality",
      );
    } finally {
      theirs.cleanup();
    }
  });

  it("cleanup removes the directory and is idempotent", () => {
    const theirs = buildTheirsTree({ tokens: TOKENS, packNames: [] });
    expect(existsSync(theirs.dir)).toBe(true);
    theirs.cleanup();
    expect(existsSync(theirs.dir)).toBe(false);
    expect(() => {
      theirs.cleanup();
    }).not.toThrow();
    expect(leftovers()).toEqual([]);
  });

  describe("with copies to keep", () => {
    const build = (copies: PluginCopies, packNames: string[] = []) =>
      buildTheirsTree({ tokens: TOKENS, packNames, copies });

    it("writes every kept guard and helper from the plugin payload, sourced core", () => {
      const theirs = build(
        noCopies({
          keptHooks: keptGuards(GUARD_NAMES),
          keptHelpers: HELPERS.map((helper) => helper.path),
        }),
      );
      try {
        for (const name of GUARD_NAMES) {
          expect(readFileSync(join(theirs.dir, guardPath(name)), "utf8")).toBe(
            payloadText(name),
          );
          expect(theirs.sources.get(guardPath(name))).toBe("core");
        }
        for (const helper of HELPERS) {
          expect(readFileSync(join(theirs.dir, helper.path), "utf8")).toBe(
            payloadText(helper.payload),
          );
          expect(theirs.sources.get(helper.path)).toBe("core");
        }
      } finally {
        theirs.cleanup();
      }
    });

    it("registers the eight core guards exactly as 1.11.0's baseline did", () => {
      const theirs = build(
        noCopies({ keptHooks: keptGuards(CORE_GUARD_NAMES) }),
      );
      try {
        expect(settingsOf(theirs.dir).hooks["PreToolUse"]).toEqual(
          core1110PreToolUse(),
        );
      } finally {
        theirs.cleanup();
      }
    });

    it("registers all nine guards as 1.11.0's eight plus guard-readonly-bash last in the Bash group", () => {
      const expected = structuredClone(core1110PreToolUse());
      expected[0]?.hooks.push(readonlyHandler);
      const theirs = build(noCopies({ keptHooks: keptGuards(GUARD_NAMES) }));
      try {
        expect(expected[0]?.matcher).toBe("Bash");
        expect(settingsOf(theirs.dir).hooks["PreToolUse"]).toEqual(expected);
      } finally {
        theirs.cleanup();
      }
    });

    it("registers only the kept guards, in the payload's order, and drops emptied groups", () => {
      const theirs = build(
        noCopies({
          keptHooks: keptGuards([
            "guard-no-commonjs.mjs",
            "guard-double-background.mjs",
          ]),
        }),
      );
      try {
        const settings = settingsOf(theirs.dir);
        expect(settings.hooks["PreToolUse"]).toEqual([
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: "node",
                args: [
                  "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-double-background.mjs",
                ],
                onFailure: "block",
                timeout: 30,
              },
            ],
          },
          {
            matcher: "Write|Edit",
            hooks: [
              {
                type: "command",
                command: "node",
                args: [
                  "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-no-commonjs.mjs",
                ],
                timeout: 30,
              },
            ],
          },
        ]);
        expect(
          existsSync(join(theirs.dir, guardPath("guard-secret-writes.mjs"))),
        ).toBe(false);
      } finally {
        theirs.cleanup();
      }
    });

    it("keeps the rest of the baseline settings and writes them as two-space JSON", () => {
      const plain = buildTheirsTree({ tokens: TOKENS, packNames: [] });
      const theirs = build(noCopies({ keptHooks: keptGuards(GUARD_NAMES) }));
      try {
        const { hooks: plainHooks, ...plainRest } = settingsOf(plain.dir);
        const { hooks, ...rest } = settingsOf(theirs.dir);
        expect(rest).toEqual(plainRest);
        expect(Object.keys(hooks)).toEqual(
          expect.arrayContaining(Object.keys(plainHooks)),
        );
        const text = settingsText(theirs.dir);
        expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
      } finally {
        plain.cleanup();
        theirs.cleanup();
      }
    });

    it("records a kept guard's own source, and the helpers as core", () => {
      const theirs = build(
        noCopies({
          keptHooks: keptGuards(
            ["guard-readonly-bash.mjs"],
            "pack:harness-extras",
          ),
          keptHelpers: [".claude/hooks/lib/agent-roster.mjs"],
        }),
      );
      try {
        expect(theirs.sources.get(guardPath("guard-readonly-bash.mjs"))).toBe(
          "pack:harness-extras",
        );
        expect(theirs.sources.get(".claude/hooks/lib/agent-roster.mjs")).toBe(
          "core",
        );
      } finally {
        theirs.cleanup();
      }
    });

    it("appends a pack's wiring after the kept guards' registrations", () => {
      const theirs = build(
        noCopies({ keptHooks: keptGuards(CORE_GUARD_NAMES) }),
        ["harness-extras"],
      );
      try {
        const pre = settingsOf(theirs.dir).hooks["PreToolUse"] ?? [];
        // A pack's hook joins the group with its own matcher, so compare
        // inside the group that holds it rather than across all groups.
        const group = pre.find((candidate) =>
          candidate.hooks.some((hook) =>
            hook.args.join(" ").includes("guard-shell-portability.mjs"),
          ),
        );
        expect(group).toBeDefined();
        const names = (group?.hooks ?? []).map((hook) => hook.args.join(" "));
        const portability = names.findIndex((name) =>
          name.includes("guard-shell-portability.mjs"),
        );
        const keptInGroup = names
          .map((name, index) => ({ name, index }))
          .filter(
            ({ name }) =>
              name.includes("/guard-") &&
              !name.includes("guard-shell-portability.mjs"),
          );
        expect(portability).toBeGreaterThan(-1);
        expect(keptInGroup.length).toBeGreaterThan(0);
        for (const { index } of keptInGroup) {
          expect(portability).toBeGreaterThan(index);
        }
        expect(theirs.sources.get(guardPath("guard-secret-writes.mjs"))).toBe(
          "core",
        );
      } finally {
        theirs.cleanup();
      }
    });

    it("adds the decision gate and its wiring from harness-extras, sourced core, and no other pack file", () => {
      const theirs = build(noCopies({ keepsDecisionGate: true }));
      try {
        const gate = ".claude/hooks/inject-decision-gate.mjs";
        expect(readFileSync(join(theirs.dir, gate), "utf8")).toBe(
          readFileSync(
            join(templatesCoreDir(), "../packs/harness-extras/files", gate),
            "utf8",
          ),
        );
        expect(theirs.sources.get(gate)).toBe("core");
        const registered = (
          settingsOf(theirs.dir).hooks["UserPromptSubmit"] ?? []
        )
          .flatMap((group) => group.hooks)
          .flatMap((hook) => hook.args);
        expect(registered).toEqual([`\${CLAUDE_PROJECT_DIR}/${gate}`]);
        expect(
          existsSync(
            join(theirs.dir, ".claude/hooks/write-compact-handoff.mjs"),
          ),
        ).toBe(false);
        expect(settingsOf(theirs.dir).hooks).not.toHaveProperty("PreCompact");
      } finally {
        theirs.cleanup();
      }
    });

    it("writes the whole skill payload, sourced skill, when it is kept", () => {
      const theirs = build(noCopies({ keptSkill: "kept" }));
      try {
        const files = skillFiles();
        expect(Object.keys(files).length).toBeGreaterThan(0);
        for (const [path, text] of Object.entries(files)) {
          expect(readFileSync(join(theirs.dir, path), "utf8")).toBe(text);
          expect(theirs.sources.get(path)).toBe("skill");
        }
      } finally {
        theirs.cleanup();
      }
    });
  });

  it("leaves no m3l-theirs-* directory behind when the build fails", () => {
    expect(() =>
      buildTheirsTree({
        tokens: TOKENS,
        packNames: [],
        coreDir: join(scratch, "no-such-core"),
      }),
    ).toThrow();
    expect(leftovers()).toEqual([]);
  });
});
