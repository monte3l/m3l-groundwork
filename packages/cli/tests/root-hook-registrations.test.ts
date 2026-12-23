// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

// Pins this repository's own .claude/settings.json ("root") against the
// registrations it was installed from: templates/core, the packs and the
// groundwork plugin. Root must match them in exec form, with their failure modes.
// The plugin is only a fallback for a guard that no longer sits in core or a
// pack; today every plugin registration is also in core.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

interface Handler {
  type?: string;
  command?: string;
  args?: string[];
  if?: string;
  onFailure?: string;
  timeout?: number;
  asyncRewake?: boolean;
}
interface Group {
  matcher?: string;
  hooks: Handler[];
}
type Hooks = Record<string, Group[]>;
interface Reg {
  id: string;
  handler: Handler;
}
// Lint forbids `${` in a plain string, so the dollar sign is spliced in.
const D = "$";
const PROJECT_HOOKS = `${D}{CLAUDE_PROJECT_DIR}/.claude/hooks/`;
const PLUGIN_HOOKS = `${D}{CLAUDE_PLUGIN_ROOT}/hooks/`;

function readJson<T>(...segments: string[]): T {
  return JSON.parse(readFileSync(join(repo, ...segments), "utf8")) as T;
}

/** Same identity for shell form and exec form: tokenise, drop quotes. */
function identify(event: string, group: Group, h: Handler): string {
  const tokens = [h.command ?? "", ...(h.args ?? [])]
    .join(" ")
    .replace(/["']/g, "")
    .split(/\s+/)
    .filter(Boolean);
  const script = (tokens[1] ?? "").split("/").pop();
  return JSON.stringify([
    event,
    group.matcher ?? null,
    script,
    h.if ?? null,
    tokens.slice(2),
  ]);
}

function collect(hooks: Hooks, normalise = (h: Handler): Handler => h): Reg[] {
  return Object.entries(hooks).flatMap(([event, groups]) =>
    groups.flatMap((g) =>
      g.hooks.map((h) => ({
        id: identify(event, g, h),
        handler: normalise(h),
      })),
    ),
  );
}

const fromPlugin = (h: Handler): Handler =>
  h.args === undefined
    ? h
    : { ...h, args: h.args.map((a) => a.replace(PLUGIN_HOOKS, PROJECT_HOOKS)) };

const root = readJson<{ hooks: Hooks; statusLine: unknown }>(
  ".claude",
  "settings.json",
);
const core = collect(
  readJson<{ hooks: Hooks }>("templates", "core", ".claude", "settings.json")
    .hooks,
);
const packNames = readdirSync(join(repo, "templates", "packs"), {
  withFileTypes: true,
})
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();
const packs = new Map(
  packNames.map((name) => [
    name,
    collect(
      readJson<{ wiring: { settings: Hooks } }>(
        "templates",
        "packs",
        name,
        "pack.json",
      ).wiring.settings,
    ),
  ]),
);
const plugin = collect(
  readJson<{ hooks: Hooks }>("packages", "plugin", "hooks", "hooks.json").hooks,
  fromPlugin,
);

// First source wins: core, then the packs, then the plugin.
const sources = new Map<string, Handler>();
for (const reg of [...core, ...[...packs.values()].flat(), ...plugin]) {
  if (!sources.has(reg.id)) sources.set(reg.id, reg.handler);
}
const rootRegs = collect(root.hooks);
const withSource = rootRegs.filter((r) => sources.has(r.id));
const rootOnly = rootRegs.filter((r) => !sources.has(r.id));

/** Hand-pinned root-only registration: identity -> full exec-form handler. */
function pin(
  event: string,
  matcher: string,
  script: string,
  rest: Pick<Handler, "if" | "onFailure" | "timeout">,
): [string, Handler] {
  const id = JSON.stringify([event, matcher, script, rest.if ?? null, []]);
  const command = script.endsWith(".sh") ? "bash" : "node";
  const args = [PROJECT_HOOKS + script];
  return [id, { type: "command", command, args, ...rest }];
}
const block = { onFailure: "block", timeout: 30 };
const git = "guard-shared-checkout.mjs";

const ROOT_ONLY = new Map<string, Handler>([
  pin("PreToolUse", "Bash", "require-signoff.sh", block),
  pin("PreToolUse", "Bash", git, { ...block, if: "Bash(git *)" }),
  pin("PreToolUse", "Write|Edit", git, block),
  pin("PreToolUse", "NotebookEdit", git, block),
  pin("PostToolUse", "Write|Edit", "nudge-invariants.mjs", { timeout: 30 }),
  ...["Write(*.mjs)", "Edit(*.mjs)", "Write(*.js)", "Edit(*.js)"].map((cond) =>
    pin("PostToolUse", "Write|Edit", "post-edit-verify.mjs", {
      if: cond,
      timeout: 180,
    }),
  ),
]);

describe("root hook registrations", () => {
  it("has registrations to compare and sources to compare against", () => {
    expect(rootRegs.length).toBeGreaterThan(0);
    expect(core.length).toBeGreaterThan(0);
    expect(withSource.length).toBeGreaterThan(0);
    expect(packs.get("harness-extras")?.length).toBeGreaterThan(0);
  });

  it.each(withSource.map((r) => [r.id, r] as const))(
    "matches its source handler exactly: %s",
    (id, reg) => {
      expect(reg.handler).toEqual(sources.get(id));
    },
  );

  it("has exactly the pinned registrations that have no source, with their full handlers", () => {
    expect(rootOnly.length).toBeGreaterThan(0);
    expect(new Map(rootOnly.map((r) => [r.id, r.handler]))).toEqual(ROOT_ONLY);
  });

  it("uses exec form for every handler", () => {
    for (const { id, handler } of rootRegs) {
      expect(["node", "bash"], id).toContain(handler.command);
      expect(handler.args?.[0]?.startsWith(PROJECT_HOOKS), id).toBe(true);
    }
  });

  it.each([
    ["core", core],
    ["harness-extras", packs.get("harness-extras") ?? []],
  ] as const)("registers every %s registration", (_name, regs) => {
    expect(regs.length).toBeGreaterThan(0);
    const present = new Set(rootRegs.map((r) => r.id));
    expect(regs.filter((r) => !present.has(r.id)).map((r) => r.id)).toEqual([]);
  });

  it("blocks on failure for guard-readonly-bash, so a crash cannot let a write through", () => {
    const regs = rootRegs.filter((r) => r.id.includes("guard-readonly-bash"));
    expect(regs).toHaveLength(1);
    expect(regs[0]?.handler.onFailure).toBe("block");
  });

  it("keeps statusLine equal to the statusline pack's", () => {
    const pack = readJson<{
      wiring: { settingsTopLevel: { statusLine: unknown } };
    }>("templates", "packs", "statusline", "pack.json");
    expect(root.statusLine).toEqual(pack.wiring.settingsTopLevel.statusLine);
  });

  it("registers no identity twice", () => {
    const ids = rootRegs.map((r) => r.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
});
