// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * A guard hook stands down only when it runs from a plugin (`CLAUDE_PLUGIN_ROOT`
 * set and the hook inside it) in a repository with no groundwork lock, or when
 * the project has its own copy: `.claude/hooks/<name>` exists in ONE directory
 * whose settings.json or settings.local.json registers it for the event and
 * tool. That directory is `CLAUDE_PROJECT_DIR` when set, else the git worktree
 * the payload's cwd is in; the main checkout does not count from a linked
 * worktree. A project's own copy never stands down. Each hook is run as a
 * child process, by path, from both layouts; `templates/**` is outside vitest
 * discovery.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, test } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
// The guards live in the plugin (`packages/plugin/hooks`), whose `lib/` also
// holds the push guard's `signed-range.mjs`; `templates/core` no longer emits
// them.
const coreHooks = join(repoRoot, "packages", "plugin", "hooks");
const hookContextPath = join(coreHooks, "lib", "hook-context.mjs");
const signedRangePath = join(coreHooks, "lib", "signed-range.mjs");
const agentRosterPath = join(coreHooks, "lib", "agent-roster.mjs");

// Built by concatenation so this file does not trip the write guards that
// scan the text of a file for a CommonJS call or an extensionless import.
const COMMONJS_SOURCE = "const x = re" + 'quire("y");\n';
const NO_EXTENSION_IMPORT = 'import { x } from ".' + '/b";\n';

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTmp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "m3l-plugin-layout-")));
  tmpDirs.push(dir);
  return dir;
}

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

/** Copies every core hook, and its lib/ directory into `dest`. */
function installHooks(dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const file of readdirSync(coreHooks)) {
    if (file.endsWith(".mjs")) cpSync(join(coreHooks, file), join(dest, file));
  }
  cpSync(join(coreHooks, "lib"), join(dest, "lib"), { recursive: true });
  cpSync(signedRangePath, join(dest, "lib", "signed-range.mjs"));
}

interface RepoOptions {
  readonly lock: boolean;
  /** Written to `.claude/settings.json` when given. */
  readonly settings?: unknown;
  /** Copy the hooks into `<repo>/.claude/hooks/`. */
  readonly projectHooks?: boolean;
}

/** A repository on `main` with one commit; returns its path. */
function makeRepo(base: string, options: RepoOptions): string {
  const repo = join(base, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# fixture\n");
  mkdirSync(join(repo, ".claude", "agents"), { recursive: true });
  writeFileSync(
    join(repo, ".claude", "agents", "code-reviewer.md"),
    "---\nname: code-reviewer\n---\n",
  );
  const tracked = ["README.md", ".claude/agents"];
  if (options.lock) {
    mkdirSync(join(repo, ".groundwork"), { recursive: true });
    writeFileSync(join(repo, ".groundwork", "groundwork.lock.json"), "{}\n");
    tracked.push(".groundwork");
  }
  if (options.settings !== undefined) {
    writeFileSync(
      join(repo, ".claude", "settings.json"),
      JSON.stringify(options.settings),
    );
  }
  if (options.projectHooks === true) {
    installHooks(join(repo, ".claude", "hooks"));
  }
  git(repo, "add", ...tracked);
  git(repo, "commit", "-q", "-m", "init");
  // Opt in to signing after the (unsigned) init commit, so the push guard vets
  // main and finds it unsigned. It only switches the push guard on: git()
  // always passes -c commit.gpgsign=false for fixture commits.
  const cfg = spawnSync("git", ["config", "commit.gpgsign", "true"], {
    cwd: repo,
  });
  if (cfg.status !== 0) throw new Error("git config commit.gpgsign failed");
  return repo;
}

interface HookCase {
  readonly name: string;
  readonly payload: (repo: string) => Record<string, unknown>;
}

const write = (file: string, content?: string) => (repo: string) => ({
  tool_name: "Write",
  tool_input: {
    file_path: join(repo, file),
    ...(content === undefined ? {} : { content }),
  },
});

const HOOKS: readonly HookCase[] = [
  { name: "guard-protected-paths.mjs", payload: write("dist/x.js") },
  {
    name: "guard-js-extension.mjs",
    payload: write("src/a.ts", NO_EXTENSION_IMPORT),
  },
  {
    name: "guard-no-commonjs.mjs",
    payload: write("src/a.ts", COMMONJS_SOURCE),
  },
  { name: "guard-branch-isolation.mjs", payload: write("src/a.ts") },
  { name: "guard-hub-src-writes.mjs", payload: write("src/a.ts") },
  {
    name: "guard-readonly-bash.mjs",
    payload: () => ({
      tool_name: "Bash",
      tool_input: { command: "rm -rf x" },
      agent_type: "code-reviewer",
      agent_id: "a1b2c3d4",
    }),
  },
  // Built by concatenation so this file does not name a dotenv path literally.
  { name: "guard-secret-writes.mjs", payload: write("." + "env", "X=1") },
  {
    name: "guard-double-background.mjs",
    payload: () => ({
      tool_name: "Bash",
      tool_input: { command: "sleep 1 &", run_in_background: true },
    }),
  },
  {
    name: "guard-git-push-signed.mjs",
    payload: () => ({
      tool_name: "Bash",
      tool_input: { command: "git push origin main" },
    }),
  },
];

function hookNamed(name: string): HookCase {
  const hook = HOOKS.find((candidate) => candidate.name === name);
  if (hook === undefined) throw new Error(`no hook ${name}`);
  return hook;
}

const HOOK_CASES = HOOKS.map((hook) => [hook.name, hook] as const);
const NO_COMMONJS = hookNamed("guard-no-commonjs.mjs");
const HUB_WRITES = hookNamed("guard-hub-src-writes.mjs");
const READONLY_BASH = hookNamed("guard-readonly-bash.mjs");

function run(
  hookPath: string,
  payload: Record<string, unknown>,
  cwd: string,
  pluginRoot?: string,
  extraEnv: NodeJS.ProcessEnv = {},
): { status: number | null; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["CLAUDE_PLUGIN_ROOT"];
  delete env["CLAUDE_PROJECT_DIR"];
  if (pluginRoot !== undefined) env["CLAUDE_PLUGIN_ROOT"] = pluginRoot;
  Object.assign(env, extraEnv);
  const result = spawnSync("node", [hookPath], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", cwd, ...payload }),
    cwd,
    env,
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

/** Plugin layout under `<base>/plugin`; returns the plugin root. */
function makePlugin(base: string): string {
  const plugin = join(base, "plugin");
  installHooks(join(plugin, "hooks"));
  return plugin;
}

const projectHook = (repo: string, hook: HookCase): string =>
  join(repo, ".claude", "hooks", hook.name);
const pluginHook = (plugin: string, hook: HookCase): string =>
  join(plugin, "hooks", hook.name);

/** The tool a hook case's payload calls, which the registered matcher must cover. */
function toolOf(hook: HookCase): string {
  return String(hook.payload("/unused")["tool_name"]);
}

const execSettings = (
  name: string,
  matcher = "Write|Edit",
  event = "PreToolUse",
) => ({
  hooks: {
    [event]: [
      {
        matcher,
        hooks: [
          {
            type: "command",
            command: "node",
            args: [`\${CLAUDE_PROJECT_DIR}/.claude/hooks/${name}`],
          },
        ],
      },
    ],
  },
});

const shellSettings = (
  name: string,
  matcher = "Write|Edit",
  event = "PreToolUse",
) => ({
  hooks: {
    [event]: [
      {
        matcher,
        hooks: [
          {
            type: "command",
            command: `node "$CLAUDE_PROJECT_DIR/.claude/hooks/${name}"`,
          },
        ],
      },
    ],
  },
});

describe("a project's own copy of a guard hook", () => {
  test.each(HOOK_CASES)("%s blocks with a groundwork lock", (_n, hook) => {
    const repo = makeRepo(makeTmp(), { lock: true, projectHooks: true });
    expect(run(projectHook(repo, hook), hook.payload(repo), repo).status).toBe(
      2,
    );
  });

  test.each(HOOK_CASES)("%s blocks without a groundwork lock", (_n, hook) => {
    const repo = makeRepo(makeTmp(), { lock: false, projectHooks: true });
    expect(run(projectHook(repo, hook), hook.payload(repo), repo).status).toBe(
      2,
    );
  });

  test.each(HOOK_CASES)(
    "%s blocks when CLAUDE_PLUGIN_ROOT names an unrelated directory",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, { lock: false, projectHooks: true });
      const unrelated = join(base, "elsewhere");
      mkdirSync(unrelated);
      const out = run(
        projectHook(repo, hook),
        hook.payload(repo),
        repo,
        unrelated,
      );
      expect(out.status).toBe(2);
    },
  );
});

describe("a project's own copy with a too-wide CLAUDE_PLUGIN_ROOT", () => {
  test.each(HOOK_CASES)(
    "%s blocks when CLAUDE_PLUGIN_ROOT is /",
    (_n, hook) => {
      const repo = makeRepo(makeTmp(), { lock: false, projectHooks: true });
      const out = run(projectHook(repo, hook), hook.payload(repo), repo, "/");
      expect(out.status).toBe(2);
    },
  );
});

describe("a plugin's copy of a guard hook", () => {
  test.each(HOOK_CASES)("%s blocks in a repo with the lock", (_n, hook) => {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true });
    const plugin = makePlugin(base);
    const out = run(pluginHook(plugin, hook), hook.payload(repo), repo, plugin);
    expect(out.status).toBe(2);
  });

  test.each(HOOK_CASES)(
    "%s stands down in a repo with no lock, where the same payload with a lock blocks",
    (_n, hook) => {
      const base = makeTmp();
      const locked = makeRepo(base, { lock: true });
      const plugin = makePlugin(base);
      const hookPath = pluginHook(plugin, hook);
      expect(run(hookPath, hook.payload(locked), locked, plugin).status).toBe(
        2,
      );

      const bare = makeRepo(makeTmp(), { lock: false });
      expect(run(hookPath, hook.payload(bare), bare, plugin).status).toBe(0);
    },
  );

  test.each(HOOK_CASES)(
    "%s stands down when settings register its own copy in exec form",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, {
        lock: true,
        projectHooks: true,
        settings: execSettings(hook.name, toolOf(hook)),
      });
      const plugin = makePlugin(base);
      const out = run(
        pluginHook(plugin, hook),
        hook.payload(repo),
        repo,
        plugin,
      );
      expect(out.status).toBe(0);
    },
  );

  test.each(HOOK_CASES)(
    "%s stands down when settings register its own copy in shell form",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, {
        lock: true,
        projectHooks: true,
        settings: shellSettings(hook.name, toolOf(hook)),
      });
      const plugin = makePlugin(base);
      const out = run(
        pluginHook(plugin, hook),
        hook.payload(repo),
        repo,
        plugin,
      );
      expect(out.status).toBe(0);
    },
  );

  test.each(HOOK_CASES)(
    "%s still blocks when settings register only a different hook",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, {
        lock: true,
        projectHooks: true,
        settings: execSettings("guard-something-else.mjs"),
      });
      const plugin = makePlugin(base);
      const out = run(
        pluginHook(plugin, hook),
        hook.payload(repo),
        repo,
        plugin,
      );
      expect(out.status).toBe(2);
    },
  );

  it("stands down when settings.local.json registers its own copy", () => {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true, projectHooks: true });
    writeFileSync(
      join(repo, ".claude", "settings.local.json"),
      JSON.stringify(shellSettings(NO_COMMONJS.name)),
    );
    const plugin = makePlugin(base);
    const out = run(
      pluginHook(plugin, NO_COMMONJS),
      NO_COMMONJS.payload(repo),
      repo,
      plugin,
    );
    expect(out.status).toBe(0);
  });

  it("does not count a mention outside the hooks block as registration", () => {
    const base = makeTmp();
    const repo = makeRepo(base, {
      lock: true,
      projectHooks: true,
      settings: { note: `.claude/hooks/${NO_COMMONJS.name}`, hooks: {} },
    });
    const plugin = makePlugin(base);
    const out = run(
      pluginHook(plugin, NO_COMMONJS),
      NO_COMMONJS.payload(repo),
      repo,
      plugin,
    );
    expect(out.status).toBe(2);
  });
});

describe("a plugin's copy stands down only for a copy present and registered in one directory", () => {
  test.each(HOOK_CASES)(
    "%s blocks when settings register its own copy but the hook file is missing",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, {
        lock: true,
        settings: execSettings(hook.name, toolOf(hook)),
      });
      const plugin = makePlugin(base);
      const out = run(
        pluginHook(plugin, hook),
        hook.payload(repo),
        repo,
        plugin,
      );
      expect(out.status).toBe(2);
    },
  );

  const registered = execSettings(HUB_WRITES.name, "Write|Edit");

  /** A main checkout and a linked worktree of it, both with the lock. */
  function checkouts(): { repo: string; worktree: string; plugin: string } {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true });
    const worktree = join(repo, ".claude", "worktrees", "w");
    mkdirSync(join(repo, ".claude", "worktrees"), { recursive: true });
    git(repo, "worktree", "add", "-q", worktree, "-b", "feat/x");
    return { repo, worktree, plugin: makePlugin(base) };
  }

  /** The hook file and a registration for it, in `dir`. */
  function giveCopy(dir: string): void {
    installHooks(join(dir, ".claude", "hooks"));
    writeFileSync(
      join(dir, ".claude", "settings.json"),
      JSON.stringify(registered),
    );
  }

  function runFromWorktree(
    fixture: { worktree: string; plugin: string },
    env: NodeJS.ProcessEnv,
  ): number | null {
    return run(
      pluginHook(fixture.plugin, HUB_WRITES),
      HUB_WRITES.payload(fixture.worktree),
      fixture.worktree,
      fixture.plugin,
      env,
    ).status;
  }

  it("blocks in a linked worktree with no copy, though the main checkout has both, with CLAUDE_PROJECT_DIR set to the worktree", () => {
    const fixture = checkouts();
    giveCopy(fixture.repo);
    expect(
      runFromWorktree(fixture, { CLAUDE_PROJECT_DIR: fixture.worktree }),
    ).toBe(2);
  });

  it("blocks in a linked worktree with no copy, though the main checkout has both, with CLAUDE_PROJECT_DIR unset", () => {
    const fixture = checkouts();
    giveCopy(fixture.repo);
    expect(runFromWorktree(fixture, {})).toBe(2);
  });

  it("blocks when CLAUDE_PROJECT_DIR is a main checkout with no copy, though the worktree the cwd is in has file and registration", () => {
    const fixture = checkouts();
    giveCopy(fixture.worktree);
    expect(runFromWorktree(fixture, { CLAUDE_PROJECT_DIR: fixture.repo })).toBe(
      2,
    );
  });

  it("stands down when CLAUDE_PROJECT_DIR is a main checkout with file and registration, though the worktree has neither", () => {
    const fixture = checkouts();
    giveCopy(fixture.repo);
    expect(runFromWorktree(fixture, { CLAUDE_PROJECT_DIR: fixture.repo })).toBe(
      0,
    );
  });

  it("stands down when settings.local.json is a symlink to a file that registers the copy", () => {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true, projectHooks: true });
    const target = join(base, "shared-settings.json");
    writeFileSync(target, JSON.stringify(registered));
    symlinkSync(target, join(repo, ".claude", "settings.local.json"));
    const plugin = makePlugin(base);
    const out = run(
      pluginHook(plugin, HUB_WRITES),
      HUB_WRITES.payload(repo),
      repo,
      plugin,
    );
    expect(out.status).toBe(0);
  });
});

describe("a plugin's copy of guard-hub-src-writes in a linked worktree", () => {
  function setup(): { repo: string; worktree: string; plugin: string } {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true });
    const worktree = join(repo, ".claude", "worktrees", "w");
    mkdirSync(join(repo, ".claude", "worktrees"), { recursive: true });
    git(repo, "worktree", "add", "-q", worktree, "-b", "feat/x");
    return { repo, worktree, plugin: makePlugin(base) };
  }

  it("blocks a hub write into the worktree's src/", () => {
    const { worktree, plugin } = setup();
    const out = run(
      pluginHook(plugin, HUB_WRITES),
      HUB_WRITES.payload(worktree),
      worktree,
      plugin,
    );
    expect(out.status).toBe(2);
  });

  it("blocks a hub write into the main checkout's src/ from the worktree", () => {
    const { repo, worktree, plugin } = setup();
    const out = run(
      pluginHook(plugin, HUB_WRITES),
      HUB_WRITES.payload(repo),
      worktree,
      plugin,
    );
    expect(out.status).toBe(2);
  });
});

describe("guard-hub-src-writes and plugin-scoped agents", () => {
  function runAgent(
    layout: "project" | "plugin",
    agent: Record<string, unknown>,
  ): number | null {
    const base = makeTmp();
    const repo = makeRepo(base, {
      lock: true,
      projectHooks: layout === "project",
    });
    const payload = { ...HUB_WRITES.payload(repo), ...agent };
    if (layout === "project") {
      return run(projectHook(repo, HUB_WRITES), payload, repo).status;
    }
    const plugin = makePlugin(base);
    return run(pluginHook(plugin, HUB_WRITES), payload, repo, plugin).status;
  }

  test.each(["project", "plugin"] as const)(
    "%s layout allows my-plugin:code-implementer",
    (layout) => {
      expect(
        runAgent(layout, {
          agent_type: "my-plugin:code-implementer",
          agent_id: "a1b2c3d4",
        }),
      ).toBe(0);
    },
  );

  test.each(["project", "plugin"] as const)(
    "%s layout blocks my-plugin:code-reviewer",
    (layout) => {
      expect(
        runAgent(layout, {
          agent_type: "my-plugin:code-reviewer",
          agent_id: "a1b2c3d4",
        }),
      ).toBe(2);
    },
  );

  it("still allows the exact name code-implementer", () => {
    expect(
      runAgent("project", {
        agent_type: "code-implementer",
        agent_id: "a1b2c3d4",
      }),
    ).toBe(0);
  });
});

describe("guard-readonly-bash with plugin-scoped reviewers", () => {
  function runBash(command: string, agentType: string): number | null {
    const repo = makeRepo(makeTmp(), { lock: true, projectHooks: true });
    return run(
      projectHook(repo, READONLY_BASH),
      {
        tool_name: "Bash",
        tool_input: { command },
        agent_type: agentType,
        agent_id: "a1b2c3d4",
      },
      repo,
    ).status;
  }

  it("blocks rm for the exact reviewer name", () => {
    expect(runBash("rm -rf x", "code-reviewer")).toBe(2);
  });

  it("blocks rm for a plugin-scoped reviewer name", () => {
    expect(runBash("rm -rf x", "my-plugin:code-reviewer")).toBe(2);
  });

  it("lets a read-only command through", () => {
    expect(runBash("cat README.md", "code-reviewer")).toBe(0);
  });
});

describe("a project's copy of guard-hub-src-writes scopes by CLAUDE_PROJECT_DIR", () => {
  function setup(): { repo: string; elsewhere: string } {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true, projectHooks: true });
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    return { repo, elsewhere };
  }

  it("blocks a hub Write into the project from an unrelated cwd", () => {
    const { repo, elsewhere } = setup();
    const out = run(
      projectHook(repo, HUB_WRITES),
      HUB_WRITES.payload(repo),
      elsewhere,
      undefined,
      { CLAUDE_PROJECT_DIR: repo },
    );
    expect(out.status).toBe(2);
  });

  it("blocks a hub Bash redirect into the project from an unrelated cwd", () => {
    const { repo, elsewhere } = setup();
    const out = run(
      projectHook(repo, HUB_WRITES),
      {
        tool_name: "Bash",
        tool_input: { command: `echo x > ${join(repo, "src", "a.ts")}` },
      },
      elsewhere,
      undefined,
      { CLAUDE_PROJECT_DIR: repo },
    );
    expect(out.status).toBe(2);
  });

  it("still guards a locked target repository without CLAUDE_PROJECT_DIR", () => {
    const { repo, elsewhere } = setup();
    const out = run(
      projectHook(repo, HUB_WRITES),
      HUB_WRITES.payload(repo),
      elsewhere,
    );
    expect(out.status).toBe(2);
  });
});

describe("a project's copy of guard-hub-src-writes follows the repository its payload targets", () => {
  const bashInto = (repo: string) => ({
    tool_name: "Bash",
    tool_input: { command: `echo x > ${join(repo, "src", "a.ts")}` },
  });

  function setup(): { hookRepo: string; elsewhere: string; base: string } {
    const base = makeTmp();
    const hookRepo = makeRepo(join(base, "hooks"), {
      lock: false,
      projectHooks: true,
    });
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    return { hookRepo, elsewhere, base };
  }

  it("blocks a Write into a locked repository from an unrelated cwd", () => {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true, projectHooks: true });
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    const out = run(
      projectHook(repo, HUB_WRITES),
      HUB_WRITES.payload(repo),
      elsewhere,
    );
    expect(out.status).toBe(2);
  });

  it("blocks a Bash redirect into a locked repository from an unrelated cwd", () => {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true, projectHooks: true });
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    const out = run(projectHook(repo, HUB_WRITES), bashInto(repo), elsewhere);
    expect(out.status).toBe(2);
  });

  it("does not guard a repository with no lock and no settings, where a locked one blocks", () => {
    const { hookRepo, elsewhere, base } = setup();
    const hookPath = projectHook(hookRepo, HUB_WRITES);
    const locked = makeRepo(join(base, "locked"), { lock: true });
    expect(run(hookPath, HUB_WRITES.payload(locked), elsewhere).status).toBe(2);

    const bare = makeRepo(join(base, "bare"), { lock: false });
    expect(run(hookPath, HUB_WRITES.payload(bare), elsewhere).status).toBe(0);
  });

  it("guards a repository with no lock whose settings register its own copy", () => {
    const { hookRepo, elsewhere, base } = setup();
    const target = makeRepo(join(base, "target"), {
      lock: false,
      settings: execSettings(HUB_WRITES.name),
    });
    const out = run(
      projectHook(hookRepo, HUB_WRITES),
      HUB_WRITES.payload(target),
      elsewhere,
    );
    expect(out.status).toBe(2);
  });
});

describe("a plugin's copy follows the repository its payload targets", () => {
  const WRITE_HOOK_CASES = HOOK_CASES.filter(
    ([, hook]) => toolOf(hook) === "Write",
  );
  const bashInto = (repo: string) => ({
    tool_name: "Bash",
    tool_input: { command: `echo x > ${join(repo, "src", "a.ts")}` },
  });

  function plain(base: string, name: string): string {
    const dir = join(base, name);
    mkdirSync(dir);
    return dir;
  }

  test.each(WRITE_HOOK_CASES)(
    "%s blocks a Write into a locked repository outside the start folder",
    (_n, hook) => {
      const base = makeTmp();
      const locked = makeRepo(join(base, "locked"), { lock: true });
      const plugin = makePlugin(base);
      const out = run(
        pluginHook(plugin, hook),
        hook.payload(locked),
        plain(base, "elsewhere"),
        plugin,
      );
      expect(out.status).toBe(2);
    },
  );

  test.each(WRITE_HOOK_CASES)(
    "%s stands down on a Write into an unlocked repository while the start folder is locked",
    (_n, hook) => {
      const base = makeTmp();
      const start = makeRepo(join(base, "start"), { lock: true });
      const other = makeRepo(join(base, "other"), { lock: true });
      const bare = makeRepo(join(base, "bare"), { lock: false });
      const plugin = makePlugin(base);
      const hookPath = pluginHook(plugin, hook);
      expect(run(hookPath, hook.payload(other), start, plugin).status).toBe(2);
      expect(run(hookPath, hook.payload(bare), start, plugin).status).toBe(0);
    },
  );

  it("blocks a Bash redirect into a locked repository from an unrelated cwd, and stands down for an unlocked one", () => {
    const base = makeTmp();
    const locked = makeRepo(join(base, "locked"), { lock: true });
    const bare = makeRepo(join(base, "bare"), { lock: false });
    const plugin = makePlugin(base);
    const elsewhere = plain(base, "elsewhere");
    const hookPath = pluginHook(plugin, HUB_WRITES);
    expect(run(hookPath, bashInto(locked), elsewhere, plugin).status).toBe(2);
    expect(run(hookPath, bashInto(bare), elsewhere, plugin).status).toBe(0);
  });

  it("lets a plugin-scoped writer spoke write into a locked repository outside the start folder, and blocks a reviewer", () => {
    const base = makeTmp();
    const locked = makeRepo(join(base, "locked"), { lock: true });
    const plugin = makePlugin(base);
    const elsewhere = plain(base, "elsewhere");
    const hookPath = pluginHook(plugin, HUB_WRITES);
    const as = (agentType: string) =>
      run(
        hookPath,
        {
          ...HUB_WRITES.payload(locked),
          agent_type: agentType,
          agent_id: "a1b2c3d4",
        },
        elsewhere,
        plugin,
      ).status;
    expect(as("groundwork:code-implementer")).toBe(0);
    expect(as("groundwork:code-reviewer")).toBe(2);
  });

  it("ignores CLAUDE_PROJECT_DIR when choosing which repository to guard", () => {
    const base = makeTmp();
    const dir = plain(base, "no-git");
    const locked = makeRepo(join(base, "locked"), { lock: true });
    const plugin = makePlugin(base);
    const elsewhere = plain(base, "elsewhere");
    const hookPath = pluginHook(plugin, HUB_WRITES);
    const env = { CLAUDE_PROJECT_DIR: dir };
    expect(
      run(hookPath, HUB_WRITES.payload(dir), elsewhere, plugin, env).status,
    ).toBe(0);
    expect(
      run(hookPath, HUB_WRITES.payload(locked), elsewhere, plugin, env).status,
    ).toBe(2);
  });
});

describe("a plugin's copy matches the registered entry's event and tool", () => {
  const bashPayload = (repo: string) => ({
    tool_name: "Bash",
    tool_input: { command: `echo x > ${join(repo, "src", "a.ts")}` },
  });

  function runPlugin(
    settings: unknown,
    payload: (repo: string) => Record<string, unknown>,
  ): number | null {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true, projectHooks: true, settings });
    const plugin = makePlugin(base);
    return run(pluginHook(plugin, HUB_WRITES), payload(repo), repo, plugin)
      .status;
  }

  it("stands down on a Write payload when own copy is registered for Write|Edit", () => {
    expect(runPlugin(execSettings(HUB_WRITES.name), HUB_WRITES.payload)).toBe(
      0,
    );
  });

  it("still blocks a Bash payload when own copy is registered only for Write|Edit", () => {
    expect(runPlugin(execSettings(HUB_WRITES.name), bashPayload)).toBe(2);
  });

  it("stands down on a Bash payload when own copy is registered for Bash", () => {
    expect(
      runPlugin(execSettings(HUB_WRITES.name, "Write|Edit|Bash"), bashPayload),
    ).toBe(0);
  });

  it("still blocks when own copy is registered under a different event", () => {
    expect(
      runPlugin(
        execSettings(HUB_WRITES.name, "Write|Edit", "PostToolUse"),
        HUB_WRITES.payload,
      ),
    ).toBe(2);
  });
});

describe("registration matching is on whole path segments", () => {
  test.each([
    [".claude/hooks/guard-no-commonjs.mjs.bak"],
    [".claude/hooks/old-guard-no-commonjs.mjs"],
    ["x.claude/hooks/guard-no-commonjs.mjs"],
  ])("%s does not count as an own copy", (named) => {
    const base = makeTmp();
    const repo = makeRepo(base, {
      lock: true,
      projectHooks: true,
      settings: {
        hooks: {
          PreToolUse: [
            {
              matcher: "Write",
              hooks: [{ type: "command", command: `node "$DIR/${named}"` }],
            },
          ],
        },
      },
    });
    const plugin = makePlugin(base);
    const out = run(
      pluginHook(plugin, NO_COMMONJS),
      NO_COMMONJS.payload(repo),
      repo,
      plugin,
    );
    expect(out.status).toBe(2);
  });
});

describe("a plugin's copy looks for the lock only up to the repository root", () => {
  it("stands down when the only lock lies above the repository", () => {
    const outer = makeTmp();
    mkdirSync(join(outer, ".groundwork"));
    writeFileSync(join(outer, ".groundwork", "groundwork.lock.json"), "{}\n");
    const repo = makeRepo(outer, { lock: false });
    const plugin = makePlugin(makeTmp());
    const out = run(
      pluginHook(plugin, NO_COMMONJS),
      NO_COMMONJS.payload(repo),
      repo,
      plugin,
    );
    expect(out.status).toBe(0);
  });
});

describe("guard-readonly-bash reads the roster from its own location", () => {
  function runFrom(agentType: string): number | null {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: true, projectHooks: true });
    const bare = join(base, "no-agents");
    mkdirSync(bare);
    return run(
      projectHook(repo, READONLY_BASH),
      {
        tool_name: "Bash",
        tool_input: { command: "rm -rf x" },
        agent_type: agentType,
        agent_id: "a1b2c3d4",
      },
      bare,
    ).status;
  }

  it("blocks a read-only reviewer when the payload cwd has no agents", () => {
    expect(runFrom("code-reviewer")).toBe(2);
  });

  it("still allows a writer spoke", () => {
    expect(runFrom("code-implementer")).toBe(0);
  });
});

interface HookContext {
  projectRoot(cwd: string): string;
  runsFromPlugin(hookUrl: string, env?: NodeJS.ProcessEnv): boolean;
  pluginSkipReason(
    hookUrl: string,
    input: unknown,
    env?: NodeJS.ProcessEnv,
  ): string | null;
}
interface AgentRoster {
  rosterName(agentType: unknown): string | undefined;
  isWriterSpoke(agentType: unknown): boolean;
}

describe("agent-roster", async () => {
  const roster = (await import(
    pathToFileURL(agentRosterPath).href
  )) as AgentRoster;

  test.each([
    ["code-implementer", "code-implementer"],
    ["test-author", "test-author"],
    ["my-plugin:code-implementer", "code-implementer"],
    ["a:b:test-author", "test-author"],
    ["code-reviewer", "code-reviewer"],
    ["groundwork:code-implementer", "code-implementer"],
    ["x:code-reviewer", "code-reviewer"],
    ["x:", undefined],
    [":", undefined],
    ["", undefined],
    [undefined, undefined],
    [42, undefined],
  ])("rosterName(%j) is %j", (input, expected) => {
    expect(roster.rosterName(input)).toBe(expected);
  });

  test.each([
    ["code-implementer", true],
    ["test-author", true],
    ["my-plugin:code-implementer", true],
    ["a:b:test-author", true],
    ["groundwork:code-implementer", true],
    ["code-reviewer", false],
    ["x:code-reviewer", false],
    ["my-plugin:code-reviewer", false],
    ["code-implementer:", false],
    ["", false],
    [":", false],
    [undefined, false],
    [42, false],
  ])("isWriterSpoke(%j) is %j", (input, expected) => {
    expect(roster.isWriterSpoke(input)).toBe(expected);
  });
});

describe("hook-context", async () => {
  const ctx = (await import(
    pathToFileURL(hookContextPath).href
  )) as HookContext;

  it("runsFromPlugin is true when the hook lies inside CLAUDE_PLUGIN_ROOT", () => {
    const base = makeTmp();
    const hookUrl = pathToFileURL(join(base, "plugin", "hooks", "g.mjs")).href;
    expect(
      ctx.runsFromPlugin(hookUrl, { CLAUDE_PLUGIN_ROOT: join(base, "plugin") }),
    ).toBe(true);
  });

  it("runsFromPlugin is false when CLAUDE_PLUGIN_ROOT is unset or empty", () => {
    const base = makeTmp();
    const hookUrl = pathToFileURL(join(base, "plugin", "hooks", "g.mjs")).href;
    expect(ctx.runsFromPlugin(hookUrl, {})).toBe(false);
    expect(ctx.runsFromPlugin(hookUrl, { CLAUDE_PLUGIN_ROOT: "" })).toBe(false);
  });

  it("runsFromPlugin is false when the hook lies outside CLAUDE_PLUGIN_ROOT", () => {
    const base = makeTmp();
    const hookUrl = pathToFileURL(join(base, "repo", ".claude", "g.mjs")).href;
    expect(
      ctx.runsFromPlugin(hookUrl, { CLAUDE_PLUGIN_ROOT: join(base, "plugin") }),
    ).toBe(false);
  });

  it("runsFromPlugin is false for a sibling directory sharing a name prefix", () => {
    const base = makeTmp();
    const hookUrl = pathToFileURL(join(base, "plugin-evil", "g.mjs")).href;
    expect(
      ctx.runsFromPlugin(hookUrl, { CLAUDE_PLUGIN_ROOT: join(base, "plugin") }),
    ).toBe(false);
  });

  it("projectRoot of a plain repo is its worktree root, from a subdirectory too", () => {
    const repo = makeRepo(makeTmp(), { lock: false });
    mkdirSync(join(repo, "sub"));
    expect(ctx.projectRoot(repo)).toBe(repo);
    expect(ctx.projectRoot(join(repo, "sub"))).toBe(repo);
  });

  it("projectRoot of a linked worktree nested in the main checkout is the main checkout", () => {
    const repo = makeRepo(makeTmp(), { lock: false });
    const worktree = join(repo, ".claude", "worktrees", "w");
    mkdirSync(join(repo, ".claude", "worktrees"), { recursive: true });
    git(repo, "worktree", "add", "-q", worktree, "-b", "feat/x");
    expect(ctx.projectRoot(worktree)).toBe(repo);
  });

  it("projectRoot of a linked worktree outside the main checkout is the worktree", () => {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: false });
    const worktree = join(base, "sibling-worktree");
    git(repo, "worktree", "add", "-q", worktree, "-b", "feat/y");
    expect(ctx.projectRoot(worktree)).toBe(worktree);
  });

  it("projectRoot outside a repository is the directory itself, realpath'd", () => {
    const base = makeTmp();
    const dir = join(base, "plain");
    mkdirSync(dir);
    const link = join(base, "link");
    symlinkSync(dir, link);
    expect(ctx.projectRoot(dir)).toBe(dir);
    expect(ctx.projectRoot(link)).toBe(dir);
  });

  describe("pluginSkipReason(hookUrl, input, env)", () => {
    const input = (cwd: string, tool = "Write") => ({
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: tool,
    });

    it("is null for a project's own copy even with no lock", () => {
      const repo = makeRepo(makeTmp(), { lock: false });
      const hookUrl = pathToFileURL(
        join(repo, ".claude", "hooks", "guard-x.mjs"),
      ).href;
      expect(
        ctx.pluginSkipReason(hookUrl, input(repo), { CLAUDE_PLUGIN_ROOT: "/" }),
      ).toBeNull();
    });

    it("names the missing lock for a plugin's copy in a bare repo", () => {
      const base = makeTmp();
      const repo = makeRepo(base, { lock: false });
      const hookUrl = pathToFileURL(
        join(base, "plugin", "hooks", "g.mjs"),
      ).href;
      expect(
        ctx.pluginSkipReason(hookUrl, input(repo), {
          CLAUDE_PLUGIN_ROOT: join(base, "plugin"),
        }),
      ).toContain("groundwork.lock.json");
    });

    it("is null for a plugin's copy in a locked repo with no own copy", () => {
      const base = makeTmp();
      const repo = makeRepo(base, { lock: true });
      const hookUrl = pathToFileURL(
        join(base, "plugin", "hooks", "g.mjs"),
      ).href;
      expect(
        ctx.pluginSkipReason(hookUrl, input(repo), {
          CLAUDE_PLUGIN_ROOT: join(base, "plugin"),
        }),
      ).toBeNull();
    });

    it("names the own copy only when event and tool match the registration", () => {
      const base = makeTmp();
      const repo = makeRepo(base, {
        lock: true,
        settings: execSettings("g.mjs", "Write"),
      });
      mkdirSync(join(repo, ".claude", "hooks"), { recursive: true });
      writeFileSync(join(repo, ".claude", "hooks", "g.mjs"), "// own copy\n");
      const hookUrl = pathToFileURL(
        join(base, "plugin", "hooks", "g.mjs"),
      ).href;
      const env = { CLAUDE_PLUGIN_ROOT: join(base, "plugin") };
      expect(ctx.pluginSkipReason(hookUrl, input(repo), env)).toContain(
        ".claude/hooks/g.mjs",
      );
      expect(
        ctx.pluginSkipReason(hookUrl, input(repo, "Bash"), env),
      ).toBeNull();
    });
  });
});

describe("a plugin's copy never polices a repository that did not opt in", () => {
  it("stands down in an unlocked cwd even when the command names a locked repository, where a locked cwd blocks", () => {
    const base = makeTmp();
    const locked = makeRepo(join(base, "locked"), { lock: true });
    const unlocked = makeRepo(join(base, "unlocked"), { lock: false });
    const plugin = makePlugin(base);
    const hookPath = pluginHook(plugin, HUB_WRITES);
    const payload = {
      tool_name: "Bash",
      tool_input: {
        command: `echo x > src/a.ts; cat ${join(locked, "README.md")}`,
      },
    };
    expect(run(hookPath, payload, locked, plugin).status).toBe(2);
    expect(run(hookPath, payload, unlocked, plugin).status).toBe(0);
  });
});

describe("a plugin's copy of guard-hub-src-writes with a relative file_path", () => {
  it("blocks in a locked cwd and stands down in an unlocked one", () => {
    const base = makeTmp();
    const locked = makeRepo(join(base, "locked"), { lock: true });
    const unlocked = makeRepo(join(base, "unlocked"), { lock: false });
    const plugin = makePlugin(base);
    const hookPath = pluginHook(plugin, HUB_WRITES);
    const payload = {
      tool_name: "Write",
      tool_input: { file_path: "src/a.ts" },
    };
    expect(run(hookPath, payload, locked, plugin).status).toBe(2);
    expect(run(hookPath, payload, unlocked, plugin).status).toBe(0);
  });
});

describe("a plugin's copy of guard-hub-src-writes in a non-git project", () => {
  it("blocks a Write into a directory holding the lock from an unrelated cwd", () => {
    const base = makeTmp();
    const project = join(base, "no-git-project");
    mkdirSync(join(project, ".groundwork"), { recursive: true });
    writeFileSync(join(project, ".groundwork", "groundwork.lock.json"), "{}\n");
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    const plugin = makePlugin(base);
    const out = run(
      pluginHook(plugin, HUB_WRITES),
      HUB_WRITES.payload(project),
      elsewhere,
      plugin,
    );
    expect(out.status).toBe(2);
  });
});

describe("a plugin's copy reports a command with more absolute paths than it scopes", () => {
  it("scopes by the first 16 paths and says so on stderr", () => {
    const base = makeTmp();
    const locked = makeRepo(join(base, "locked"), { lock: true });
    const plain = join(base, "plain");
    mkdirSync(plain);
    const plugin = makePlugin(base);
    const filler = Array.from(
      { length: 17 },
      (_unused, index) => `cat /nonexistent-dir-${String(index)}/x;`,
    ).join(" ");
    const command = `${filler} echo x > ${join(locked, "src", "a.ts")}`;
    const out = run(
      pluginHook(plugin, HUB_WRITES),
      { tool_name: "Bash", tool_input: { command } },
      plain,
      plugin,
    );
    expect(out.status).toBe(0);
    expect(out.stderr).toMatch(/absolute paths/);
  });
});

interface HookContextTargets {
  projectRoots(cwd: string, env?: NodeJS.ProcessEnv): string[];
  payloadTargets(input: unknown): string[];
}

describe("hook-context legacy and target helpers", async () => {
  const ctx = (await import(
    pathToFileURL(hookContextPath).href
  )) as HookContextTargets;

  it("projectRoots(cwd, env) keeps the legacy form: the cwd's project plus CLAUDE_PROJECT_DIR", () => {
    const base = makeTmp();
    const repo = makeRepo(base, { lock: false });
    const dir = join(base, "plain");
    mkdirSync(dir);
    expect(ctx.projectRoots(repo, { CLAUDE_PROJECT_DIR: dir })).toEqual([
      repo,
      dir,
    ]);
    expect(ctx.projectRoots(repo, {})).toEqual([repo]);
  });

  it("payloadTargets leaves out paths under /dev, /proc and /sys", () => {
    expect(
      ctx.payloadTargets({
        tool_name: "Bash",
        tool_input: { command: "ls /usr 2>/dev/null > /proc/x" },
      }),
    ).toEqual(["/usr"]);
  });
});

const NEW_GATED = [
  "guard-secret-writes.mjs",
  "guard-double-background.mjs",
  "guard-git-push-signed.mjs",
].map((name) => [name, hookNamed(name)] as const);

/** Runs a hook with raw stdin that is not JSON; `cwd` is the repo. */
function runNonJson(hookPath: string, repo: string, pluginRoot?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["CLAUDE_PLUGIN_ROOT"];
  delete env["CLAUDE_PROJECT_DIR"];
  if (pluginRoot !== undefined) env["CLAUDE_PLUGIN_ROOT"] = pluginRoot;
  return spawnSync("node", [hookPath], {
    input: "this is not json",
    cwd: repo,
    env,
    encoding: "utf8",
  });
}

describe("the plugin gate runs before the payload-unreadable fail-closed check", () => {
  test.each(NEW_GATED)(
    "%s in a plugin stands down on non-JSON input in a repo with no lock",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, { lock: false });
      const plugin = makePlugin(base);
      expect(runNonJson(pluginHook(plugin, hook), repo, plugin).status).toBe(0);
    },
  );

  test.each(NEW_GATED)(
    "%s in a plugin still fails closed on non-JSON input with a lock",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, { lock: true });
      const plugin = makePlugin(base);
      expect(runNonJson(pluginHook(plugin, hook), repo, plugin).status).toBe(2);
    },
  );

  test.each(NEW_GATED)(
    "%s as a project copy fails closed on non-JSON input with no lock",
    (_n, hook) => {
      const repo = makeRepo(makeTmp(), { lock: false, projectHooks: true });
      expect(runNonJson(projectHook(repo, hook), repo).status).toBe(2);
    },
  );
});

describe("a plugin copy whose lib/hook-context.mjs is unusable", () => {
  /** Plugin with only the guard in hooks/; the push guard's helper goes to <base>/bin/lib. */
  function bareGuardPlugin(base: string, name: string): string {
    const plugin = join(base, "plugin");
    mkdirSync(join(plugin, "hooks"), { recursive: true });
    cpSync(join(coreHooks, name), join(plugin, "hooks", name));
    mkdirSync(join(base, "bin", "lib"), { recursive: true });
    cpSync(signedRangePath, join(base, "bin", "lib", "signed-range.mjs"));
    return plugin;
  }

  test.each(NEW_GATED)(
    "%s with no lib/ warns and runs as a project copy, blocking without a lock",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, { lock: false });
      const plugin = bareGuardPlugin(base, hook.name);
      const out = run(
        pluginHook(plugin, hook),
        hook.payload(repo),
        repo,
        plugin,
      );
      expect(out.status).toBe(2);
      expect(out.stderr).toContain(
        "lib/hook-context.mjs is missing or unreadable",
      );
      expect(out.stderr).toContain("running as a project's copy");
    },
  );

  test.each(NEW_GATED)(
    "%s fails closed when pluginSkipReason throws",
    (_n, hook) => {
      const base = makeTmp();
      const repo = makeRepo(base, { lock: true });
      const plugin = bareGuardPlugin(base, hook.name);
      mkdirSync(join(plugin, "hooks", "lib"));
      writeFileSync(
        join(plugin, "hooks", "lib", "hook-context.mjs"),
        'export function pluginSkipReason() { throw new Error("boom"); }\n',
      );
      cpSync(signedRangePath, join(plugin, "hooks", "lib", "signed-range.mjs"));
      const out = run(
        pluginHook(plugin, hook),
        hook.payload(repo),
        repo,
        plugin,
      );
      expect(out.status).not.toBe(0);
    },
  );
});

describe("a project copy runs without a .claude/hooks/lib directory", () => {
  test.each(NEW_GATED)("%s still blocks its blocking payload", (_n, hook) => {
    const repo = makeRepo(makeTmp(), { lock: false });
    mkdirSync(join(repo, ".claude", "hooks"), { recursive: true });
    cpSync(join(coreHooks, hook.name), projectHook(repo, hook));
    mkdirSync(join(repo, "bin", "lib"), { recursive: true });
    cpSync(signedRangePath, join(repo, "bin", "lib", "signed-range.mjs"));
    expect(run(projectHook(repo, hook), hook.payload(repo), repo).status).toBe(
      2,
    );
  });
});
