// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Acceptance check for the baseline: a fresh core-only project (no pack)
 * refuses a write from the read-only `code-reviewer` through Bash, and no
 * longer emits the decision-gate hook, which moved to the harness-extras pack.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emitTemplate } from "../../src/emit.js";
import { templatesCoreDir } from "../../src/main.js";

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
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["CLAUDE_PROJECT_DIR"];
  delete env["CLAUDE_PLUGIN_ROOT"];
  const result = spawnSync(
    "node",
    [join(dir, ".claude", "hooks", "guard-readonly-bash.mjs")],
    {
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
    },
  );
  return { status: result.status, stderr: result.stderr };
}

describe("a fresh core-only project", () => {
  it("refuses a write from code-reviewer through Bash", () => {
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

  it("registers guard-readonly-bash on PreToolUse Bash, blocking on failure", () => {
    const settings = JSON.parse(
      readFileSync(join(dir, ".claude", "settings.json"), "utf8"),
    ) as { hooks: Record<string, Registration[]> };
    const isGuard = (h: Registration["hooks"][number]): boolean =>
      (h.args ?? []).some((arg) =>
        arg.endsWith(".claude/hooks/guard-readonly-bash.mjs"),
      );
    const entries = (settings.hooks["PreToolUse"] ?? []).filter((entry) =>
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
