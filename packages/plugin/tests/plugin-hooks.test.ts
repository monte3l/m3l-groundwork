// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The guards live in `packages/plugin/hooks/` and nowhere else, and
 * `hooks.json` there is the source of their registrations (the baseline no
 * longer registers them). `bin/sync-plugin-hooks.mjs` is reduced to a checker
 * (`findProblems`) plus one copy (`writeSharedLib`, for
 * `lib/protected-paths.mjs`, which the baseline also keeps). These tests prove
 * the committed tree is fit to ship, that each defect is reported, that
 * `hooks.json` registers the nine guards as pinned by hand here, that a
 * project opts in by lock or by its shared settings, and that each shipped
 * hook runs from the plugin layout.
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

interface Problem {
  path: string;
  problem: string;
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
  PLUGIN_LIB: string[];
  SHARED_LIB: { rel: string; source: string }[];
  TARGET_DIR: string;
  defaultRoot(): string;
  importProblem(specifier: string, inLib: boolean): string | null;
  imports(source: string): { specifier: string; dynamic: boolean }[];
  OPTIONAL_IMPORTS: Record<string, readonly string[]>;
  findProblems(root?: string): Problem[];
  writeSharedLib(root?: string): string[];
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const pluginDir = join(repoRoot, "packages", "plugin");
const sync = (await import(
  pathToFileURL(join(repoRoot, "bin", "sync-plugin-hooks.mjs")).href
)) as SyncModule;

const TARGET_REL = join("packages", "plugin", "hooks");
const PROTECTED_SRC_REL = join(
  "templates",
  "core",
  ".claude",
  "hooks",
  "lib",
  "protected-paths.mjs",
);
const PROTECTED_COPY_REL = "packages/plugin/hooks/lib/protected-paths.mjs";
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

/** A scratch root holding only the inputs `findProblems` reads. */
function makeRoot(): string {
  const root = makeTmp();
  cpSync(join(repoRoot, TARGET_REL), join(root, TARGET_REL), {
    recursive: true,
  });
  mkdirSync(dirname(join(root, PROTECTED_SRC_REL)), { recursive: true });
  cpSync(join(repoRoot, PROTECTED_SRC_REL), join(root, PROTECTED_SRC_REL));
  return root;
}

/** Every problem as one `path problem` string, to match on. */
function found(root: string): string[] {
  return sync.findProblems(root).map((p) => `${p.path} ${p.problem}`);
}

function prepend(file: string, text: string): void {
  writeFileSync(file, `${text}${readFileSync(file, "utf8")}`);
}

const committedHooksJson = JSON.parse(
  readFileSync(join(pluginDir, "hooks", "hooks.json"), "utf8"),
) as { hooks: Events };

const allArgs = (events: Events): string[] =>
  Object.values(events)
    .flat()
    .flatMap((entry) => entry.hooks.flatMap((handler) => handler.args));

describe("the committed plugin hooks", () => {
  it("are fit to ship", () => {
    expect(sync.findProblems(repoRoot)).toEqual([]);
    expect(sync.findProblems(sync.defaultRoot())).toEqual([]);
  });

  it("ship exactly the nine guards and the four helpers, pinned by hand", () => {
    expect(sync.PLUGIN_HOOKS).toEqual([
      "guard-branch-isolation.mjs",
      "guard-double-background.mjs",
      "guard-git-push-signed.mjs",
      "guard-hub-src-writes.mjs",
      "guard-js-extension.mjs",
      "guard-no-commonjs.mjs",
      "guard-protected-paths.mjs",
      "guard-readonly-bash.mjs",
      "guard-secret-writes.mjs",
    ]);
    expect(sync.PLUGIN_LIB).toEqual([
      "lib/agent-roster.mjs",
      "lib/hook-context.mjs",
      "lib/protected-paths.mjs",
      "lib/signed-range.mjs",
    ]);
    expect(sync.TARGET_DIR).toBe("packages/plugin/hooks");
    expect(sync.SHARED_LIB).toEqual([
      {
        rel: "lib/protected-paths.mjs",
        source: "templates/core/.claude/hooks/lib/protected-paths.mjs",
      },
    ]);
  });
});

describe("findProblems", () => {
  const hooksJson = join(TARGET_REL, "hooks.json");

  it("is empty for an untouched copy", () => {
    expect(sync.findProblems(makeRoot())).toEqual([]);
  });

  it("reports a missing file", () => {
    const root = makeRoot();
    const rel = "packages/plugin/hooks/guard-no-commonjs.mjs";
    rmSync(join(root, rel));
    const problems = sync.findProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.path).toBe(rel);
    expect(problems[0]?.problem).toMatch(/missing/);
  });

  it("reports a stray file", () => {
    const root = makeRoot();
    const rel = "packages/plugin/hooks/lib/stray.mjs";
    writeFileSync(join(root, rel), "export {};\n");
    const problems = sync.findProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.path).toBe(rel);
    expect(problems[0]?.problem).toMatch(/not a file the plugin ships/);
  });

  it("reports a bare-package import in a guard", () => {
    const root = makeRoot();
    prepend(
      join(root, TARGET_REL, "guard-no-commonjs.mjs"),
      'import fc from "fast-check";\n',
    );
    const problems = found(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/guard-no-commonjs\.mjs[^\n]*fast-check/);
  });

  it("reports a bare-package import in a lib helper", () => {
    const root = makeRoot();
    prepend(
      join(root, TARGET_REL, "lib", "signed-range.mjs"),
      'import fc from "fast-check";\n',
    );
    const problems = found(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/signed-range\.mjs[^\n]*fast-check/);
  });

  it("reports a lib file that imports from ./lib/", () => {
    const root = makeRoot();
    prepend(
      join(root, TARGET_REL, "lib", "agent-roster.mjs"),
      'import "./lib/hook-context.mjs";\n',
    );
    const problems = found(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/agent-roster\.mjs/);
  });

  describe("the optional import", () => {
    const optional = '"../../bin/lib/signed-range.mjs"';

    it("lets the unmodified tree through, and names it only for the push guard", () => {
      expect(found(makeRoot())).toEqual([]);
      expect(sync.OPTIONAL_IMPORTS).toEqual({
        "guard-git-push-signed.mjs": ["../../bin/lib/signed-range.mjs"],
      });
    });

    it("reports a static import of the optional specifier in the push guard", () => {
      const root = makeRoot();
      prepend(
        join(root, TARGET_REL, "guard-git-push-signed.mjs"),
        `import ${optional};\n`,
      );
      const problems = found(root);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(
        /guard-git-push-signed\.mjs[^\n]*signed-range\.mjs/,
      );
    });

    it("reports the same dynamic import in another file", () => {
      const root = makeRoot();
      const file = join(root, TARGET_REL, "guard-no-commonjs.mjs");
      writeFileSync(
        file,
        `${readFileSync(file, "utf8")}\nawait import(${optional});\n`,
      );
      const problems = found(root);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(
        /guard-no-commonjs\.mjs[^\n]*signed-range\.mjs/,
      );
    });
  });

  describe("hooks.json", () => {
    function edit(root: string, change: (events: Events) => void): void {
      const file = join(root, hooksJson);
      const parsed = JSON.parse(readFileSync(file, "utf8")) as {
        hooks: Events;
      };
      change(parsed.hooks);
      writeFileSync(file, JSON.stringify(parsed, null, 2));
    }

    it("reports a shipped guard it does not register", () => {
      const root = makeRoot();
      edit(root, (events) => {
        for (const [event, entries] of Object.entries(events)) {
          events[event] = entries
            .map((entry) => ({
              ...entry,
              hooks: entry.hooks.filter(
                (h) => !(h.args[0] ?? "").endsWith("/guard-no-commonjs.mjs"),
              ),
            }))
            .filter((entry) => entry.hooks.length > 0);
        }
      });
      const problems = found(root);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(
        /hooks\.json[^\n]*does not register guard-no-commonjs\.mjs/,
      );
    });

    it("reports a registration of a file the plugin does not ship", () => {
      const root = makeRoot();
      edit(root, (events) => {
        events["PreToolUse"]?.push({
          matcher: "Bash",
          hooks: [
            {
              type: "command",
              command: "node",
              args: [`${PLUGIN_PREFIX}/hooks/guard-extra.mjs`],
              timeout: 30,
            },
          ],
        });
      });
      const problems = found(root);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/hooks\.json[^\n]*guard-extra\.mjs/);
    });

    it("reports a hooks.json that is not valid JSON", () => {
      const root = makeRoot();
      writeFileSync(join(root, hooksJson), "{ not json");
      const problems = sync.findProblems(root);
      expect(problems).toHaveLength(1);
      expect(problems[0]?.path).toBe("packages/plugin/hooks/hooks.json");
      expect(problems[0]?.problem).toMatch(/not valid JSON/);
    });

    it("does not mind whitespace", () => {
      const root = makeRoot();
      const file = join(root, hooksJson);
      writeFileSync(
        file,
        JSON.stringify(JSON.parse(readFileSync(file, "utf8")) as unknown),
      );
      expect(sync.findProblems(root)).toEqual([]);
    });
  });

  describe("the shared lib/protected-paths.mjs", () => {
    it("reports a drifted copy, and writeSharedLib repairs it", () => {
      const root = makeRoot();
      const file = join(root, PROTECTED_COPY_REL);
      writeFileSync(file, `${readFileSync(file, "utf8")}x`);
      const problems = sync.findProblems(root);
      expect(problems).toHaveLength(1);
      expect(problems[0]?.path).toBe(PROTECTED_COPY_REL);
      expect(problems[0]?.problem).toContain(
        "templates/core/.claude/hooks/lib/protected-paths.mjs",
      );
      expect(sync.writeSharedLib(root)).toEqual([PROTECTED_COPY_REL]);
      expect(sync.findProblems(root)).toEqual([]);
      expect(readFileSync(file, "utf8")).toBe(
        readFileSync(join(repoRoot, PROTECTED_SRC_REL), "utf8"),
      );
    });

    it("reports the copy when the baseline's source is edited instead", () => {
      const root = makeRoot();
      const source = join(root, PROTECTED_SRC_REL);
      writeFileSync(source, `${readFileSync(source, "utf8")}// edited\n`);
      const problems = sync.findProblems(root);
      expect(problems).toHaveLength(1);
      expect(problems[0]?.path).toBe(PROTECTED_COPY_REL);
    });

    it("writeSharedLib writes nothing when the copy is current", () => {
      expect(sync.writeSharedLib(makeRoot())).toEqual([]);
    });

    it("writeSharedLib restores a deleted copy", () => {
      const root = makeRoot();
      rmSync(join(root, PROTECTED_COPY_REL));
      expect(sync.writeSharedLib(root)).toEqual([PROTECTED_COPY_REL]);
      expect(existsSync(join(root, PROTECTED_COPY_REL))).toBe(true);
      expect(sync.findProblems(root)).toEqual([]);
    });
  });
});

describe("hooks.json registers the nine guards, pinned by hand", () => {
  // [guard, matcher, onFailure] in file order; every handler is `node` with
  // one arg and a 30 second timeout.
  const EXPECTED: [string, string, string | undefined][] = [
    ["guard-git-push-signed.mjs", "Bash", "block"],
    ["guard-double-background.mjs", "Bash", "block"],
    ["guard-secret-writes.mjs", "Bash", "block"],
    ["guard-hub-src-writes.mjs", "Bash", "block"],
    ["guard-readonly-bash.mjs", "Bash", "block"],
    ["guard-js-extension.mjs", "Write|Edit", undefined],
    ["guard-no-commonjs.mjs", "Write|Edit", undefined],
    ["guard-protected-paths.mjs", "Write|Edit", "block"],
    ["guard-branch-isolation.mjs", "Write|Edit", "block"],
    ["guard-hub-src-writes.mjs", "Write|Edit", "block"],
    ["guard-secret-writes.mjs", "Write|Edit", "block"],
    ["guard-secret-writes.mjs", "NotebookEdit", "block"],
  ];

  it("has only a PreToolUse event", () => {
    expect(Object.keys(committedHooksJson.hooks)).toEqual(["PreToolUse"]);
  });

  it("registers each handler with the event, matcher, onFailure and timeout expected", () => {
    const actual = (committedHooksJson.hooks["PreToolUse"] ?? []).flatMap(
      (entry) =>
        entry.hooks.map((h) => [
          (h.args[0] ?? "").split("/").pop(),
          entry.matcher,
          h.onFailure,
        ]),
    );
    expect(actual).toEqual(EXPECTED);
  });

  test.each(EXPECTED.map(([name, matcher]) => [name, matcher]))(
    "%s under %s runs `node ${CLAUDE_PLUGIN_ROOT}/hooks/<name>` with a 30 second timeout",
    (name, matcher) => {
      const handler = (committedHooksJson.hooks["PreToolUse"] ?? [])
        .filter((entry) => entry.matcher === matcher)
        .flatMap((entry) => entry.hooks)
        .find((h) => h.args[0] === `${PLUGIN_PREFIX}/hooks/${name}`);
      expect(handler).toMatchObject({
        type: "command",
        command: "node",
        args: [`${PLUGIN_PREFIX}/hooks/${name}`],
        timeout: 30,
      });
    },
  );

  it("registers every shipped guard and nothing else", () => {
    expect([...new Set(allArgs(committedHooksJson.hooks))].sort()).toEqual(
      sync.PLUGIN_HOOKS.map((name) => `${PLUGIN_PREFIX}/hooks/${name}`).sort(),
    );
  });
});

describe("importProblem and imports", () => {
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
    expect(
      sync
        .imports(source)
        .map((i) => i.specifier)
        .sort(),
    ).toEqual(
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
    expect(sync.imports(source).map((i) => i.specifier)).toEqual(["node:path"]);
  });

  it("marks a dynamic import() as dynamic and every other form as static", () => {
    const source = [
      'import a from "node:fs";',
      'import "./lib/side.mjs";',
      'export { b } from "node:path";',
      'const m = await import("../../x.mjs");',
    ].join("\n");
    const list = sync.imports(source);
    expect(list).toHaveLength(4);
    expect(list).toContainEqual({ specifier: "../../x.mjs", dynamic: true });
    for (const specifier of ["node:fs", "./lib/side.mjs", "node:path"]) {
      expect(list).toContainEqual({ specifier, dynamic: false });
    }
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
    // A registration alone is not a copy: the plugin keeps guarding until the
    // project's own file exists too.
    expect(exec(event, handler, violating(own), own).status).toBe(2);
    mkdirSync(join(own, ".claude", "hooks"), { recursive: true });
    writeFileSync(join(own, ".claude", "hooks", name), "// project copy\n");
    expect(exec(event, handler, violating(own), own).status).toBe(0);
  });
});

describe("opting in through the shared settings, with no lock", () => {
  const hookPath = join(pluginDir, "hooks", "guard-protected-paths.mjs");

  /** A lockless repo whose settings files hold the given text, if any. */
  function lockless(files: Record<string, string>): string {
    const repo = makeRepo(false);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(repo, ".claude", name), text);
    }
    return repo;
  }

  const enabled = (value: unknown): string =>
    JSON.stringify({ enabledPlugins: { "groundwork@monte3l": value } });

  it("guards a repo whose shared settings enable groundwork@monte3l", () => {
    const repo = lockless({ "settings.json": enabled(true) });
    expect(run(hookPath, write("dist/x.js")(repo), repo).status).toBe(2);
  });

  test.each([
    ["enabled false", { "settings.json": enabled(false) }],
    ["no settings file", {}],
    [
      "another plugin enabled",
      {
        "settings.json": JSON.stringify({
          enabledPlugins: { "other@monte3l": true },
        }),
      },
    ],
    [
      "enabled only in settings.local.json",
      { "settings.local.json": enabled(true) },
    ],
    ["malformed settings.json", { "settings.json": "{ not json" }],
  ])("does not guard a repo with %s", (_label, files) => {
    const repo = lockless(files);
    expect(run(hookPath, write("dist/x.js")(repo), repo).status).toBe(0);
  });
});
