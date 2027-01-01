// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Acceptance check for the baseline plus the plugin's guard: a fresh core-only
 * project (no pack) has the read-only `code-reviewer` agent, and the plugin's
 * `guard-readonly-bash.mjs`, run against that project, refuses a write from it
 * through Bash. The baseline itself ships no guard and registers none: the
 * plugin does, and the baseline names the plugin.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emitTemplate } from "../../src/emit.js";
import { templatesCoreDir } from "../../src/main.js";

const here = dirname(fileURLToPath(import.meta.url));
const pluginHooks = join(here, "..", "..", "..", "plugin", "hooks");

interface Registration {
  matcher?: string;
  hooks: { args?: string[]; command?: string; onFailure?: string }[];
}

let dir: string;

beforeEach(() => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "m3l-core-ro-")));
  dir = join(base, "proj");
  emitTemplate(templatesCoreDir(), dir, { PROJECT_NAME: "acme", YEAR: "2026" });
});

afterEach(() => {
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

function runHook(
  agentType: string,
  command: string,
): { status: number | null; stderr: string } {
  // Outside a plugin the hook reads the roster beside itself (two levels
  // above the hook file), so mirror the layout of a project that runs its own
  // copy: the plugin's guard and `lib/` under the project's `.claude/hooks/`.
  const hooksDir = join(dir, ".claude", "hooks");
  mkdirSync(join(hooksDir, "lib"), { recursive: true });
  const hook = join(hooksDir, "guard-readonly-bash.mjs");
  copyFileSync(join(pluginHooks, "guard-readonly-bash.mjs"), hook);
  for (const name of ["agent-roster.mjs", "hook-context.mjs"]) {
    copyFileSync(join(pluginHooks, "lib", name), join(hooksDir, "lib", name));
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["CLAUDE_PROJECT_DIR"];
  delete env["CLAUDE_PLUGIN_ROOT"];
  const result = spawnSync("node", [hook], {
    input: JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
      agent_type: agentType,
      agent_id: "x",
      cwd: dir,
    }),
    cwd: dir,
    env,
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

function readSettings(): {
  hooks: Record<string, unknown>;
  enabledPlugins?: Record<string, unknown>;
} {
  return JSON.parse(
    readFileSync(join(dir, ".claude", "settings.json"), "utf8"),
  ) as { hooks: Record<string, unknown> };
}

describe("a fresh core-only project", () => {
  it("refuses a write from code-reviewer through the plugin's guard", () => {
    const result = runHook("code-reviewer", "echo x > src/index.ts");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("[guard-readonly-bash]");
  });

  it("lets code-implementer run the same command", () => {
    expect(runHook("code-implementer", "echo x > src/index.ts").status).toBe(0);
  });

  it("lets code-reviewer run a read command", () => {
    expect(runHook("code-reviewer", "git diff").status).toBe(0);
  });

  it("ships no guard-readonly-bash copy and registers no PreToolUse guard", () => {
    expect(
      existsSync(join(dir, ".claude", "hooks", "guard-readonly-bash.mjs")),
    ).toBe(false);
    expect(Object.hasOwn(readSettings().hooks, "PreToolUse")).toBe(false);
  });

  it("names the plugin that registers guard-readonly-bash on PreToolUse Bash, blocking on failure", () => {
    expect(readSettings().enabledPlugins?.["groundwork@monte3l"]).toBe(true);
    const manifest = JSON.parse(
      readFileSync(join(pluginHooks, "hooks.json"), "utf8"),
    ) as { hooks: Record<string, Registration[]> };
    const isGuard = (h: Registration["hooks"][number]): boolean =>
      (h.args ?? []).some((arg) =>
        arg.endsWith("/hooks/guard-readonly-bash.mjs"),
      );
    const entries = (manifest.hooks["PreToolUse"] ?? []).filter((entry) =>
      entry.hooks.some(isGuard),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.matcher).toBe("Bash");
    expect(entries[0]?.hooks.find(isGuard)?.onFailure).toBe("block");
  });

  it("registers no UserPromptSubmit hook and emits no decision gate", () => {
    const text = readFileSync(join(dir, ".claude", "settings.json"), "utf8");
    const settings = JSON.parse(text) as { hooks: Record<string, unknown> };
    expect(Object.hasOwn(settings.hooks, "UserPromptSubmit")).toBe(false);
    expect(text).not.toContain("inject-decision-gate");
    expect(
      existsSync(join(dir, ".claude", "hooks", "inject-decision-gate.mjs")),
    ).toBe(false);
  });
});
