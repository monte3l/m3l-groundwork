// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/** `registersHook`: whether a settings.json text runs a given hook file. */
import { describe, expect, it } from "vitest";
import { registersHook } from "../src/hook-registrations.js";

const HOOK = ".claude/hooks/guard-js-extension.mjs";

const settingsWith = (handler: Record<string, unknown>): string =>
  JSON.stringify({
    hooks: { PreToolUse: [{ matcher: "Write", hooks: [handler] }] },
  });

describe("registersHook", () => {
  it.each([
    [
      "an args string",
      {
        type: "command",
        command: "node",
        args: [`\${CLAUDE_PROJECT_DIR}/${HOOK}`],
      },
    ],
    ["a command string", { type: "command", command: `node "./${HOOK}"` }],
    [
      "a path with backslashes",
      {
        type: "command",
        command: "node",
        args: [String.raw`.claude\hooks\guard-js-extension.mjs`],
      },
    ],
  ])("is true when a handler names the hook in %s", (_name, handler) => {
    expect(registersHook(settingsWith(handler), HOOK)).toBe(true);
  });

  it.each([
    ["a longer file name", `${HOOK}.bak`],
    ["a file whose name only starts the same", `${HOOK}x`],
    ["another hook", ".claude/hooks/guard-no-commonjs.mjs"],
  ])("is false for %s", (_name, named) => {
    expect(
      registersHook(
        settingsWith({ type: "command", command: "node", args: [named] }),
        HOOK,
      ),
    ).toBe(false);
  });

  it("finds a registration under any event and any group", () => {
    const text = JSON.stringify({
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "true" }] }],
        UserPromptSubmit: [
          { hooks: [{ type: "command", command: "node", args: [HOOK] }] },
        ],
      },
    });
    expect(registersHook(text, HOOK)).toBe(true);
  });

  it("does not count a mention outside the hooks object", () => {
    const text = JSON.stringify({
      note: HOOK,
      hooks: { PreToolUse: [] },
    });
    expect(registersHook(text, HOOK)).toBe(false);
  });

  it.each([
    ["text that is not JSON", "{ not json"],
    ["a JSON array", "[]"],
    ["a JSON string", JSON.stringify(HOOK)],
    ["an object with no hooks", "{}"],
    ["a hooks value that is not an object", JSON.stringify({ hooks: HOOK })],
  ])("is false for %s", (_name, text) => {
    expect(registersHook(text, HOOK)).toBe(false);
  });
});
