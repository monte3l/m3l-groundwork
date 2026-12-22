// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `bin/sync-plugin-hooks.mjs` copies the plugin-ready guards from
 * `templates/core` into `packages/plugin/hooks/`. These tests prove the
 * committed copies are current, that drift is detected and repaired, that the
 * generated `hooks.json` mirrors the baseline, and that each shipped hook runs
 * from the plugin layout.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, test } from "vitest";

interface Drift {
  path: string;
  problem: "missing" | "changed" | "extra";
}
interface Handler {
  type: string;
  command: string;
  args: string[];
  onFailure?: string;
  timeout?: number;
}
interface HookEntry {
  matcher?: string;
  hooks: Handler[];
}
type Events = Record<string, HookEntry[]>;
interface SyncModule {
  PLUGIN_HOOKS: string[];
  TARGET_DIR: string;
  defaultRoot(): string;
  importSpecifiers(source: string): string[];
  importProblem(specifier: string, inLib: boolean): string | null;
  imports(source: string): { specifier: string; dynamic: boolean }[];
  BUNDLED_LIB: { rel: string; source: string }[];
  OPTIONAL_IMPORTS: Record<string, readonly string[]>;
  pluginHooksJson(
    settings: unknown,
    names?: readonly string[],
  ): { hooks: Events };
  planPluginHooks(root?: string): Map<string, string>;
  findDrift(root?: string): Drift[];
  writePluginHooks(root?: string): string[];
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const pluginDir = join(repoRoot, "packages", "plugin");
const sync = (await import(
  pathToFileURL(join(repoRoot, "bin", "sync-plugin-hooks.mjs")).href
)) as SyncModule;

const HOOKS_REL = join("templates", "core", ".claude", "hooks");
const SETTINGS_REL = join("templates", "core", ".claude", "settings.json");
const SIGNED_RANGE_SRC_REL = join(
  "templates",
  "core",
  "bin",
  "lib",
  "signed-range.mjs",
);
const SIGNED_RANGE_COPY_REL = "packages/plugin/hooks/lib/signed-range.mjs";
const TARGET_REL = join("packages", "plugin", "hooks");
const PLUGIN_PREFIX = "${CLAUDE_PLUGIN_ROOT}";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTmp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "m3l-plugin-hooks-")));
  tmpDirs.push(dir);
  return dir;
}

/** A scratch root holding only the inputs the sync reads. */
function makeRoot(): string {
  const root = makeTmp();
  cpSync(join(repoRoot, HOOKS_REL), join(root, HOOKS_REL), {
    recursive: true,
  });
  mkdirSync(dirname(join(root, SIGNED_RANGE_SRC_REL)), { recursive: true });
  cpSync(
    join(repoRoot, SIGNED_RANGE_SRC_REL),
    join(root, SIGNED_RANGE_SRC_REL),
  );
  cpSync(join(repoRoot, SETTINGS_REL), join(root, SETTINGS_REL));
  cpSync(join(repoRoot, TARGET_REL), join(root, TARGET_REL), {
    recursive: true,
  });
  return root;
}

const baselineSettings = JSON.parse(
  readFileSync(join(repoRoot, SETTINGS_REL), "utf8"),
) as { hooks: Events };

const committedHooksJson = JSON.parse(
  readFileSync(join(pluginDir, "hooks", "hooks.json"), "utf8"),
) as { hooks: Events };

interface Registration {
  event: string;
  matcher: string | undefined;
  handler: Handler;
}

/** Every handler of `events` whose first arg ends in `/<name>`. */
function registrations(events: Events, name: string): Registration[] {
  const found: Registration[] = [];
  for (const [event, entries] of Object.entries(events)) {
    for (const entry of entries) {
      for (const handler of entry.hooks) {
        if (handler.args[0]?.endsWith(`/${name}`) === true) {
          found.push({ event, matcher: entry.matcher, handler });
        }
      }
    }
  }
  return found;
}

const allArgs = (events: Events): string[] =>
  Object.values(events)
    .flat()
    .flatMap((entry) => entry.hooks.flatMap((handler) => handler.args));

describe("the committed plugin hook copies", () => {
  it("are current with templates/core", () => {
    expect(sync.findDrift(repoRoot)).toEqual([]);
    expect(sync.findDrift(sync.defaultRoot())).toEqual([]);
  });
});

describe("drift detection and repair", () => {
  const hooksJson = join(TARGET_REL, "hooks.json");

  it("is empty for an untouched copy", () => {
    expect(sync.findDrift(makeRoot())).toEqual([]);
  });

  test.each([
    ["packages/plugin/hooks/guard-no-commonjs.mjs"],
    ["packages/plugin/hooks/lib/hook-context.mjs"],
    ["packages/plugin/hooks/lib/signed-range.mjs"],
    ["packages/plugin/hooks/guard-git-push-signed.mjs"],
  ])(
    "reports a one-character hand edit to %s as changed, and write repairs it",
    (rel) => {
      const root = makeRoot();
      const file = join(root, rel);
      writeFileSync(file, `${readFileSync(file, "utf8")}x`);
      expect(sync.findDrift(root)).toEqual([{ path: rel, problem: "changed" }]);
      expect(sync.writePluginHooks(root)).toEqual([rel]);
      expect(sync.findDrift(root)).toEqual([]);
      expect(readFileSync(file, "utf8")).toBe(
        readFileSync(join(repoRoot, rel), "utf8"),
      );
    },
  );

  it("reports the bundled plugin copy changed when its templates/core source is edited", () => {
    const root = makeRoot();
    const source = join(root, SIGNED_RANGE_SRC_REL);
    writeFileSync(source, `${readFileSync(source, "utf8")}// edited\n`);
    expect(sync.findDrift(root)).toEqual([
      { path: SIGNED_RANGE_COPY_REL, problem: "changed" },
    ]);
  });

  it("plans the bundled helper as the exact text of its templates/core source", () => {
    const expected = readFileSync(
      join(repoRoot, "templates", "core", "bin", "lib", "signed-range.mjs"),
      "utf8",
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(sync.planPluginHooks(repoRoot).get("lib/signed-range.mjs")).toBe(
      expected,
    );
  });

  it("reports a deleted copy as missing, and write restores it", () => {
    const root = makeRoot();
    const rel = "packages/plugin/hooks/guard-no-commonjs.mjs";
    rmSync(join(root, rel));
    expect(sync.findDrift(root)).toEqual([{ path: rel, problem: "missing" }]);
    sync.writePluginHooks(root);
    expect(sync.findDrift(root)).toEqual([]);
    expect(existsSync(join(root, rel))).toBe(true);
  });

  it("reports an extra file as extra, and write removes it", () => {
    const root = makeRoot();
    const rel = "packages/plugin/hooks/lib/stray.mjs";
    writeFileSync(join(root, rel), "export {};\n");
    expect(sync.findDrift(root)).toEqual([{ path: rel, problem: "extra" }]);
    expect(sync.writePluginHooks(root)).toContain(rel);
    expect(existsSync(join(root, rel))).toBe(false);
    expect(sync.findDrift(root)).toEqual([]);
  });

  it("reports an edited registration in hooks.json as changed, and write repairs it", () => {
    const root = makeRoot();
    const file = join(root, hooksJson);
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      hooks: Events;
    };
    const first = parsed.hooks["PreToolUse"]?.[0];
    if (first === undefined) throw new Error("no PreToolUse entry");
    first.matcher = "Bash|Read";
    writeFileSync(file, JSON.stringify(parsed, null, 2));
    expect(sync.findDrift(root)).toEqual([
      { path: "packages/plugin/hooks/hooks.json", problem: "changed" },
    ]);
    sync.writePluginHooks(root);
    expect(sync.findDrift(root)).toEqual([]);
  });

  it("reports an unparsable hooks.json as changed", () => {
    const root = makeRoot();
    writeFileSync(join(root, hooksJson), "{ not json");
    expect(sync.findDrift(root)).toEqual([
      { path: "packages/plugin/hooks/hooks.json", problem: "changed" },
    ]);
  });

  it("does not treat hooks.json re-serialised with other whitespace as drift", () => {
    const root = makeRoot();
    const file = join(root, hooksJson);
    const compact = JSON.stringify(
      JSON.parse(readFileSync(file, "utf8")) as unknown,
    );
    writeFileSync(file, compact);
    expect(compact).not.toBe(readFileSync(join(repoRoot, hooksJson), "utf8"));
    expect(sync.findDrift(root)).toEqual([]);
    expect(sync.writePluginHooks(root)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(compact);
  });
});

describe("pluginHooksJson", () => {
  const generated = sync.pluginHooksJson(baselineSettings).hooks;

  test.each(sync.PLUGIN_HOOKS.map((name) => [name]))(
    "%s keeps the baseline's event, matcher, onFailure and timeout",
    (name) => {
      const expected = registrations(baselineSettings.hooks, name);
      expect(expected.length).toBeGreaterThan(0);
      const project = (r: Registration, arg: string) => ({
        event: r.event,
        matcher: r.matcher,
        onFailure: r.handler.onFailure,
        timeout: r.handler.timeout,
        arg,
      });
      expect(
        registrations(generated, name).map((r) =>
          project(r, r.handler.args[0] ?? ""),
        ),
      ).toEqual(
        expected.map((r) => project(r, `${PLUGIN_PREFIX}/hooks/${name}`)),
      );
    },
  );

  it("registers no hook the plugin does not ship", () => {
    const args = allArgs(generated);
    expect(args.length).toBeGreaterThan(0);
    for (const arg of args) {
      expect(arg.startsWith(`${PLUGIN_PREFIX}/hooks/`)).toBe(true);
      expect(sync.PLUGIN_HOOKS).toContain(arg.split("/").pop());
    }
    for (const name of ["post-edit-verify.mjs"]) {
      // The baseline does register them, so their absence is a real filter.
      expect(
        registrations(baselineSettings.hooks, name).length,
      ).toBeGreaterThan(0);
      expect(JSON.stringify(generated)).not.toContain(name);
    }
  });

  it("throws when a shipped hook is not registered in the settings", () => {
    expect(() => sync.pluginHooksJson({ hooks: {} })).toThrowError(
      /does not register/,
    );
    expect(() =>
      sync.pluginHooksJson(baselineSettings, [
        ...sync.PLUGIN_HOOKS,
        "guard-unregistered.mjs",
      ]),
    ).toThrowError(/guard-unregistered\.mjs/);
  });

  it("throws when the settings have no hooks block", () => {
    expect(() => sync.pluginHooksJson({})).toThrowError(/no hooks block/);
  });
});

describe("importSpecifiers and importProblem", () => {
  test.each([
    ["node:fs", false],
    ["./lib/x.mjs", false],
    ["./x.mjs", true],
  ])("allows %s (inLib=%s)", (specifier, inLib) => {
    expect(sync.importProblem(specifier, inLib)).toBeNull();
  });

  test.each([
    ["fast-check", false],
    ["fast-check", true],
    ["../bin/lib/x.mjs", false],
    ["./lib/x.mjs", true],
    ["./x.mjs", false],
  ])("rejects %s (inLib=%s)", (specifier, inLib) => {
    expect(sync.importProblem(specifier, inLib)).toContain(specifier);
  });

  it("reads static, side-effect, re-export and dynamic imports", () => {
    const source = [
      'import { a } from "node:fs";',
      'import "./lib/side.mjs";',
      'export { b } from "fast-check";',
      'const m = await import("./lib/dyn.mjs");',
    ].join("\n");
    expect(sync.importSpecifiers(source).sort()).toEqual(
      ["./lib/dyn.mjs", "./lib/side.mjs", "fast-check", "node:fs"].sort(),
    );
  });

  it("ignores an import named only in a line or block comment", () => {
    const source = [
      '// import x from "fast-check";',
      "/* import y from",
      ' "other-pkg"; */',
      'import z from "node:path";',
    ].join("\n");
    expect(sync.importSpecifiers(source)).toEqual(["node:path"]);
  });

  it("makes planPluginHooks throw when a shipped hook gains a bare-package import", () => {
    const root = makeRoot();
    const file = join(root, HOOKS_REL, "guard-no-commonjs.mjs");
    writeFileSync(
      file,
      `import fc from "fast-check";\n${readFileSync(file, "utf8")}`,
    );
    expect(() => sync.planPluginHooks(root)).toThrowError(/fast-check/);
    expect(() => sync.findDrift(root)).toThrowError(/guard-no-commonjs\.mjs/);
  });

  it("marks a dynamic import() as dynamic and every other form as static", () => {
    const source = [
      'import a from "node:fs";',
      'import "./lib/side.mjs";',
      'export { b } from "node:path";',
      'const m = await import("../../x.mjs");',
    ].join("\n");
    const found = sync.imports(source);
    expect(found).toHaveLength(4);
    expect(found).toContainEqual({ specifier: "../../x.mjs", dynamic: true });
    for (const specifier of ["node:fs", "./lib/side.mjs", "node:path"]) {
      expect(found).toContainEqual({ specifier, dynamic: false });
    }
  });

  describe("optional imports", () => {
    const optional = '"../../bin/lib/signed-range.mjs"';

    it("lets the unmodified tree through", () => {
      expect(() => sync.planPluginHooks(makeRoot())).not.toThrow();
      expect(sync.OPTIONAL_IMPORTS["guard-git-push-signed.mjs"]).toEqual([
        "../../bin/lib/signed-range.mjs",
      ]);
    });

    it("refuses a static import of the optional specifier in the push guard", () => {
      const root = makeRoot();
      const file = join(root, HOOKS_REL, "guard-git-push-signed.mjs");
      writeFileSync(file, `import ${optional};\n${readFileSync(file, "utf8")}`);
      expect(() => sync.planPluginHooks(root)).toThrowError(
        /guard-git-push-signed\.mjs[^\n]*signed-range\.mjs/,
      );
    });

    it("refuses the same dynamic import in another file", () => {
      const root = makeRoot();
      const file = join(root, HOOKS_REL, "guard-no-commonjs.mjs");
      writeFileSync(
        file,
        `${readFileSync(file, "utf8")}\nawait import(${optional});\n`,
      );
      expect(() => sync.planPluginHooks(root)).toThrowError(
        /guard-no-commonjs\.mjs[^\n]*signed-range\.mjs/,
      );
    });

    it("refuses a bare-package import in the bundled helper", () => {
      const root = makeRoot();
      const file = join(root, SIGNED_RANGE_SRC_REL);
      writeFileSync(
        file,
        `import fc from "fast-check";\n${readFileSync(file, "utf8")}`,
      );
      expect(() => sync.planPluginHooks(root)).toThrowError(
        /signed-range\.mjs[^\n]*fast-check/,
      );
    });
  });

  it("makes planPluginHooks throw when a lib file imports from ./lib/", () => {
    const root = makeRoot();
    const file = join(root, HOOKS_REL, "lib", "agent-roster.mjs");
    writeFileSync(
      file,
      `import "./lib/hook-context.mjs";\n${readFileSync(file, "utf8")}`,
    );
    expect(() => sync.planPluginHooks(root)).toThrowError(/agent-roster\.mjs/);
  });
});

// Built by concatenation so the write guards that scan this file's text for a
// CommonJS call or an extensionless import do not trip on it.
const COMMONJS_SOURCE = "const x = re" + 'quire("y");\n';
const NO_EXTENSION_IMPORT = 'import { x } from ".' + '/b";\n';

const write = (file: string, content?: string) => (repo: string) => ({
  tool_name: "Write",
  tool_input: {
    file_path: join(repo, file),
    ...(content === undefined ? {} : { content }),
  },
});

// Keyed by "<hook>|<matcher>", as registered in hooks.json.
const PAYLOADS: Record<string, (repo: string) => Record<string, unknown>> = {
  "guard-protected-paths.mjs|Write|Edit": write("dist/x.js"),
  "guard-js-extension.mjs|Write|Edit": write("src/a.ts", NO_EXTENSION_IMPORT),
  "guard-no-commonjs.mjs|Write|Edit": write("src/a.ts", COMMONJS_SOURCE),
  "guard-branch-isolation.mjs|Write|Edit": write("src/a.ts"),
  "guard-hub-src-writes.mjs|Write|Edit": write("src/a.ts"),
  "guard-hub-src-writes.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "echo x > src/a.ts" },
  }),
  // The agent_type names a read-only agent present in the fixture's roster.
  "guard-readonly-bash.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "echo x > src/a.ts" },
    agent_type: "code-reviewer",
    agent_id: "x",
  }),
  // Dotenv names are built by concatenation so this file never names one.
  "guard-secret-writes.mjs|Write|Edit": write("." + "env", "X=1"),
  "guard-secret-writes.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "echo X=1 > ." + "env" },
  }),
  "guard-secret-writes.mjs|NotebookEdit": (repo) => ({
    tool_name: "NotebookEdit",
    tool_input: { notebook_path: join(repo, "." + "env"), new_source: "X=1" },
  }),
  "guard-double-background.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "sleep 1 &", run_in_background: true },
  }),
  "guard-git-push-signed.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "git push origin main" },
  }),
};

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync(
    "git",
    [
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

function makeRepo(lock: boolean): string {
  const repo = join(makeTmp(), "repo");
  mkdirSync(join(repo, ".claude", "agents"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# fixture\n");
  writeFileSync(
    join(repo, ".claude", "agents", "code-reviewer.md"),
    "---\nname: code-reviewer\n---\n",
  );
  const tracked = ["README.md", ".claude/agents"];
  if (lock) {
    mkdirSync(join(repo, ".groundwork"), { recursive: true });
    writeFileSync(join(repo, ".groundwork", "groundwork.lock.json"), "{}\n");
    tracked.push(".groundwork");
  }
  git(repo, "add", ...tracked);
  git(repo, "commit", "-q", "-m", "init");
  // Switch signing on after the unsigned init commit so the push guard finds
  // main unsigned; git() still passes -c commit.gpgsign=false for fixtures.
  // Set for locked and bare repos alike, so the bare case proves the
  // stand-down rather than signing being off.
  const cfg = spawnSync("git", ["config", "commit.gpgsign", "true"], {
    cwd: repo,
  });
  if (cfg.status !== 0) throw new Error("git config commit.gpgsign failed");
  return repo;
}

function run(
  hookPath: string,
  payload: Record<string, unknown>,
  cwd: string,
): { status: number | null; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["CLAUDE_PROJECT_DIR"];
  env["CLAUDE_PLUGIN_ROOT"] = pluginDir;
  const result = spawnSync("node", [hookPath], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", cwd, ...payload }),
    cwd,
    env,
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

describe("the plugin's hooks.json", () => {
  test.each(
    [...new Set(allArgs(committedHooksJson.hooks))].map((arg) => [arg]),
  )("%s names an existing file", (arg) => {
    expect(arg.startsWith(`${PLUGIN_PREFIX}/`)).toBe(true);
    expect(existsSync(arg.replace(PLUGIN_PREFIX, pluginDir))).toBe(true);
  });
});

describe("the shipped hooks run from the plugin directory", () => {
  // One entry per (hook, matcher) registration, e.g. "guard-x.mjs|Write|Edit".
  const keys = [
    ...new Set(
      Object.values(committedHooksJson.hooks)
        .flat()
        .flatMap((entry) =>
          entry.hooks.map(
            (h) =>
              `${(h.args[0] ?? "").split("/").pop() ?? ""}|${entry.matcher ?? ""}`,
          ),
        ),
    ),
  ];

  it("has a payload for every hook and matcher in hooks.json and no other", () => {
    expect([...keys].sort()).toEqual(Object.keys(PAYLOADS).sort());
  });

  test.each(keys.map((key) => [key]))(
    "%s blocks a violating payload with a lock and stands down without one",
    (key) => {
      const payload = PAYLOADS[key];
      if (payload === undefined) throw new Error(`no payload for ${key}`);
      const name = key.split("|")[0] ?? "";
      const hookPath = join(pluginDir, "hooks", name);
      const locked = makeRepo(true);
      expect(run(hookPath, payload(locked), locked).status).toBe(2);
      const bare = makeRepo(false);
      expect(run(hookPath, payload(bare), bare).status).toBe(0);
    },
  );

  it("the push guard blocks as an unsigned push, having found the bundled helper", () => {
    const payload = PAYLOADS["guard-git-push-signed.mjs|Bash"];
    if (payload === undefined) throw new Error("no push payload");
    const repo = makeRepo(true);
    const result = run(
      join(pluginDir, "hooks", "guard-git-push-signed.mjs"),
      payload(repo),
      repo,
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("refusing to push unsigned");
    expect(result.stderr).not.toContain("signed-range.mjs is missing");
  });
});

// An allowed call per registration, keyed like PAYLOADS. The fixture sits on
// main, so a Write to src/ would be refused by the branch and hub guards.
const BENIGN: Record<string, (repo: string) => Record<string, unknown>> = {
  "guard-protected-paths.mjs|Write|Edit": write("README.md"),
  "guard-js-extension.mjs|Write|Edit": write(
    "src/a.ts",
    'import { x } from "./b.js";\n',
  ),
  "guard-no-commonjs.mjs|Write|Edit": write(
    "src/a.ts",
    "export const a = 1;\n",
  ),
  "guard-branch-isolation.mjs|Write|Edit": write("docs/a.md"),
  "guard-hub-src-writes.mjs|Write|Edit": write("docs/a.md"),
  "guard-hub-src-writes.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "echo hello" },
  }),
  // A read the read-only agent's allowlist permits.
  "guard-readonly-bash.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "git diff" },
    agent_type: "code-reviewer",
    agent_id: "x",
  }),
  "guard-secret-writes.mjs|Write|Edit": write("docs/a.md", "# hello\n"),
  "guard-secret-writes.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "echo hello" },
  }),
  "guard-secret-writes.mjs|NotebookEdit": (repo) => ({
    tool_name: "NotebookEdit",
    tool_input: { notebook_path: join(repo, "a.ipynb"), new_source: "x = 1" },
  }),
  "guard-double-background.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "sleep 1", run_in_background: true },
  }),
  "guard-git-push-signed.mjs|Bash": () => ({
    tool_name: "Bash",
    tool_input: { command: "git status" },
  }),
};

describe("plugin smoke: hooks.json entries run as Claude Code runs them", () => {
  const rows = Object.entries(committedHooksJson.hooks).flatMap(
    ([event, entries]) =>
      entries.flatMap((entry) =>
        entry.hooks.map((handler) => {
          const name = (handler.args[0] ?? "").split("/").pop() ?? "";
          const matcher = entry.matcher ?? "";
          return [
            `${event} ${matcher} ${name}`,
            event,
            matcher,
            name,
            handler,
          ] as const;
        }),
      ),
  );

  /** Spawns the handler exactly as hooks.json declares it. */
  function exec(
    event: string,
    handler: Handler,
    payload: Record<string, unknown>,
    cwd: string,
  ) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env["CLAUDE_PROJECT_DIR"];
    env["CLAUDE_PLUGIN_ROOT"] = pluginDir;
    return spawnSync(
      handler.command,
      handler.args.map((arg) => arg.replace(PLUGIN_PREFIX, pluginDir)),
      {
        input: JSON.stringify({ hook_event_name: event, cwd, ...payload }),
        cwd,
        env,
        encoding: "utf8",
        timeout: (handler.timeout ?? 0) * 1000,
      },
    );
  }

  it("has a benign call for every registration and no other", () => {
    expect(Object.keys(BENIGN).sort()).toEqual(Object.keys(PAYLOADS).sort());
  });

  test.each(rows)("%s", (_label, event, matcher, name, handler) => {
    const key = `${name}|${matcher}`;
    const violating = PAYLOADS[key];
    const benign = BENIGN[key];
    if (violating === undefined || benign === undefined) {
      throw new Error(`no payload for ${key}`);
    }
    expect(handler.type).toBe("command");
    expect(handler.timeout).toBeGreaterThan(0);

    const locked = makeRepo(true);
    const bad = violating(locked);
    expect(String(bad["tool_name"])).toMatch(new RegExp(`^(?:${matcher})$`));
    const blocked = exec(event, handler, bad, locked);
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).not.toBe("");

    expect(exec(event, handler, benign(locked), locked).status).toBe(0);

    const bare = makeRepo(false);
    const idle = exec(event, handler, violating(bare), bare);
    expect(idle.status).toBe(0);
    expect(idle.stdout).toBe("");
    expect(idle.stderr).toBe("");

    const own = makeRepo(true);
    writeFileSync(
      join(own, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          [event]: [
            {
              matcher,
              hooks: [
                {
                  type: "command",
                  command: "node",
                  args: [`.claude/hooks/${name}`],
                },
              ],
            },
          ],
        },
      }),
    );
    expect(exec(event, handler, violating(own), own).status).toBe(0);
  });
});
