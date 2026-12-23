/**
 * Where a guard hook runs, and whether it should run at all. Shared by every
 * `guard-*.mjs` hook so a hook works the same from the project's own
 * `.claude/hooks/` and from a Claude Code plugin's copy.
 *
 * Two questions, answered from the payload (its `cwd` and the paths it
 * targets) rather than from `CLAUDE_PROJECT_DIR`, which is the directory the
 * session started in: it does not follow a session into a linked worktree or
 * another repository, and a plugin's copy cannot assume it is a groundwork
 * project:
 *
 *  - `projectRoots(input, hookUrl)`: the directories a guard scopes an
 *    absolute path to.
 *  - `pluginSkipReason(hookUrl, input)`: why a plugin's copy of a hook stands
 *    down, or null when it runs. A project's own copy never stands down.
 *    Only here does `CLAUDE_PROJECT_DIR` matter to a plugin's copy: it names
 *    the settings the session loaded, so the project copies that really run.
 *
 * Nothing here reads stdin or exits. The one thing printed is a stderr line
 * when git itself cannot run, because the scope then falls back to `cwd`.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** The lock every groundwork-managed project carries, relative to its root. */
export const LOCK_PATH = ".groundwork/groundwork.lock.json";

/** The project's shared settings, which every contributor gets. */
const SHARED_SETTINGS = ".claude/settings.json";

/** Settings files that can register a project's own copy of a hook. */
const SETTINGS_FILES = [SHARED_SETTINGS, ".claude/settings.local.json"];

/** This plugin's key in a settings file's `enabledPlugins`. */
export const PLUGIN_ID = "groundwork@monte3l";

function realOr(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

const gitCache = new Map();

/**
 * `git -C dir <args>`'s trimmed output, or undefined when it fails. A plain
 * "not a git repository" is an expected answer and stays quiet; git missing
 * or timing out is reported on stderr, since the caller then degrades to
 * scoping by `cwd` alone. Memoised per process: a hook asks the same few
 * questions several times.
 */
function gitPath(dir, args) {
  const key = JSON.stringify([dir, args]);
  if (gitCache.has(key)) return gitCache.get(key);
  let out;
  try {
    out = execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    const signal =
      error && typeof error === "object" ? error.signal : undefined;
    if (code === "ENOENT" || signal) {
      process.stderr.write(
        `hook-context: git ${args.join(" ")} could not run (${String(code ?? signal)}); scoping by cwd only.\n`,
      );
    }
    out = "";
  }
  const value = out === "" ? undefined : out;
  gitCache.set(key, value);
  return value;
}

function isInside(child, parent) {
  return (
    child === parent ||
    child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)
  );
}

/**
 * The working tree `cwd` is in (`git rev-parse --show-toplevel`), or `cwd`
 * itself outside a repository.
 *
 * @param {string} cwd
 * @returns {string}
 */
export function worktreeRoot(cwd) {
  const top = gitPath(cwd, ["rev-parse", "--show-toplevel"]);
  return realOr(top ?? cwd);
}

/**
 * The project a hook guards, for a payload `cwd`: the main checkout when the
 * session runs in a linked worktree nested inside it (such as
 * `.claude/worktrees/<name>`), so a write from that worktree into the main
 * checkout stays in scope, as it did when `CLAUDE_PROJECT_DIR` anchored it;
 * otherwise the worktree `cwd` is in; `cwd` itself outside a repository.
 *
 * @param {string} cwd
 * @returns {string}
 */
export function projectRoot(cwd) {
  const top = worktreeRoot(cwd);
  // Relative to `cwd` when git prints a relative path (no --path-format,
  // which needs git 2.31).
  const common = gitPath(cwd, ["rev-parse", "--git-common-dir"]);
  if (common === undefined) return top;
  const main = realOr(dirname(resolve(cwd, common)));
  return isInside(top, main) ? main : top;
}

/**
 * Every directory a guard scopes an absolute path to. A path inside any of
 * them is in the project:
 *
 *  - `projectRoot(cwd)`, the repository the payload's `cwd` is in;
 *  - the repository of each path the payload targets (`payloadTargets`), when
 *    that repository opted in: it carries the groundwork lock, its shared
 *    settings enable the plugin, or its settings register their own copy of
 *    this hook. So a session started in one folder
 *    still guards a groundwork project it writes into elsewhere, and never
 *    polices a repository that did not opt in;
 *  - `CLAUDE_PROJECT_DIR`, for a project's own copy only. The project's
 *    settings loaded that copy, so the session's project directory is the
 *    project. A plugin's copy is installed for the user, not for one project,
 *    so it never anchors there.
 *
 * A plugin's copy counts the cwd's repository only when it opted in too, so a
 * Bash command run in a repository that never opted in is not policed merely
 * because it names a groundwork project's path.
 *
 * The 1.10.0 form `projectRoots(cwd, env)` still works, with its old answer
 * (the cwd's project and `CLAUDE_PROJECT_DIR`), so a project whose update
 * refreshes this file but keeps a customized hook does not break.
 *
 * @param {unknown} input The hook payload, or a `cwd` string (1.10.0 form).
 * @param {string | NodeJS.ProcessEnv} [hookUrl] `import.meta.url` of the
 *   hook; the environment in the 1.10.0 form.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function projectRoots(input, hookUrl, env = process.env) {
  if (typeof input === "string") {
    const legacyEnv =
      hookUrl !== null && typeof hookUrl === "object" ? hookUrl : env;
    return withSessionDir([projectRoot(input)], legacyEnv);
  }
  const name = basename(fileURLToPath(hookUrl));
  const fromPlugin = runsFromPlugin(hookUrl, env);
  const optedIn = (dir) =>
    scopeRoots(dir).some(
      (root) => projectOptedIn(root) || registersOwnCopy(root, name),
    );
  const cwd = payloadCwd(input);
  const roots = [];
  if (!fromPlugin || optedIn(cwd)) roots.push(projectRoot(cwd));
  for (const dir of targetDirs(input)) {
    if (optedIn(dir)) roots.push(repositoryRoot(dir));
  }
  return fromPlugin ? [...new Set(roots)] : withSessionDir(roots, env);
}

/** `roots` and `CLAUDE_PROJECT_DIR` when set, without duplicates. */
function withSessionDir(roots, env) {
  const sessionDir = env.CLAUDE_PROJECT_DIR;
  const all =
    typeof sessionDir === "string" && sessionDir !== ""
      ? [...roots, realOr(sessionDir)]
      : roots;
  return [...new Set(all)];
}

/** Most absolute paths a Bash command's scope is taken from. */
const MAX_COMMAND_TARGETS = 16;

/**
 * An absolute POSIX path word in a shell command: a `/` at the start of a
 * word, after `=` (`--out=/x`) or after a redirect, up to the next shell
 * metacharacter or quote. Not seen, so not scoped: a path the shell builds
 * (`$HOME/x`, `~/x`), one glued to a short flag (`-o/x`) or after a colon
 * (`host:/x`, `PATH=a:/x`), and a quoted path is cut at its first space.
 */
const ABSOLUTE_WORD = /(?:^|[\s"'=<>|;&(`])(\/[^\s"'<>|;&()`]+)/g;

/** Set once the cap note is printed, so a hook asking twice prints it once. */
let capNoted = false;

/** Kernel and device paths a command names that are never a project. */
const SYSTEM_PATH = /^\/(?:dev|proc|sys)(?:\/|$)/;

/**
 * The distinct existing directories of the payload's targets, at most
 * `MAX_COMMAND_TARGETS`. Past the cap the rest are left out, and a stderr
 * line says so, because the scope is then narrower than the command.
 */
function targetDirs(input) {
  const targets = payloadTargets(input);
  if (targets.length > MAX_COMMAND_TARGETS && !capNoted) {
    capNoted = true;
    process.stderr.write(
      `hook-context: the command names ${targets.length} absolute paths; scoping by the first ${MAX_COMMAND_TARGETS}.\n`,
    );
  }
  return [...new Set(targets.slice(0, MAX_COMMAND_TARGETS).map(existingDir))];
}

function payloadObject(input) {
  return input !== null && typeof input === "object" ? input : {};
}

function toolInputOf(input) {
  const toolInput = payloadObject(input).tool_input;
  return toolInput !== null && typeof toolInput === "object" ? toolInput : {};
}

/**
 * True for a Bash payload: `tool_name` is `Bash`, or there is no tool name and
 * the input carries a string `command`.
 *
 * @param {unknown} input
 * @returns {boolean}
 */
export function isBashPayload(input) {
  const toolName = payloadObject(input).tool_name;
  return (
    toolName === "Bash" ||
    (toolName === undefined && typeof toolInputOf(input).command === "string")
  );
}

/**
 * The absolute paths a payload acts on. For a Bash payload, every distinct
 * absolute path word in its command, in order, leaving out `/dev`, `/proc`
 * and `/sys`; otherwise its `tool_input.file_path` and
 * `tool_input.notebook_path`, a relative one resolved against the payload's
 * `cwd`.
 *
 * @param {unknown} input
 * @returns {string[]}
 */
export function payloadTargets(input) {
  const toolInput = toolInputOf(input);
  if (isBashPayload(input)) {
    const command = toolInput.command;
    if (typeof command !== "string") return [];
    const found = new Set();
    for (const match of command.matchAll(ABSOLUTE_WORD)) {
      if (!SYSTEM_PATH.test(match[1])) found.add(match[1]);
    }
    return [...found];
  }
  const cwd = payloadCwd(input);
  return ["file_path", "notebook_path"]
    .map((key) => toolInput[key])
    .filter((value) => typeof value === "string" && value !== "")
    .map((value) => resolve(cwd, value));
}

/**
 * The nearest existing directory at or above `path`: a file's own directory,
 * or the deepest ancestor of a path that does not exist yet.
 */
function existingDir(path) {
  let dir = resolve(path);
  while (!existsSync(dir)) {
    const parent = dirname(dir);
    if (parent === dir) return dir;
    dir = parent;
  }
  try {
    return statSync(dir).isDirectory() ? dir : dirname(dir);
  } catch (error) {
    // It existed a moment ago; scope by the path itself and say so.
    const code = error && typeof error === "object" ? error.code : undefined;
    process.stderr.write(
      `hook-context: could not stat ${dir} (${String(code ?? error)}); scoping by the path itself.\n`,
    );
    return dir;
  }
}

/**
 * The project a directory belongs to: `projectRoot(dir)` inside a repository,
 * otherwise the directory above it that holds the lock, or `dir` itself.
 */
function repositoryRoot(dir) {
  if (gitPath(dir, ["rev-parse", "--show-toplevel"]) !== undefined) {
    return projectRoot(dir);
  }
  return lockAbove(dir) ?? realOr(dir);
}

/**
 * Where to look for the lock and a project's own registration for a
 * directory: its worktree, its main checkout, and the first directory above
 * it that holds the lock.
 */
function scopeRoots(dir) {
  return [
    ...new Set(
      [worktreeRoot(dir), projectRoot(dir), lockAbove(dir)].filter(
        (root) => root !== undefined,
      ),
    ),
  ];
}

/**
 * The payload's `cwd` when it is a non-empty string, else this process's.
 *
 * @param {unknown} input
 * @returns {string}
 */
export function payloadCwd(input) {
  const cwd =
    input !== null && typeof input === "object"
      ? /** @type {{ cwd?: unknown }} */ (input).cwd
      : undefined;
  return typeof cwd === "string" && cwd !== "" ? cwd : process.cwd();
}

/**
 * True when the hook at `hookUrl` runs from a plugin: `CLAUDE_PLUGIN_ROOT` is
 * set, the hook file lies inside it, and the file is not in a `.claude/hooks/`
 * directory. Claude Code sets that variable for a plugin's hook commands, and
 * a plugin keeps its hooks in its own `hooks/`. A project's copy always sits in
 * `.claude/hooks/`, so a stray or too-wide value (`/`, the home directory) in
 * a project hook's environment cannot make the project's copy stand down.
 *
 * @param {string} hookUrl `import.meta.url` of the hook.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function runsFromPlugin(hookUrl, env = process.env) {
  const root = env.CLAUDE_PLUGIN_ROOT;
  if (typeof root !== "string" || root === "") return false;
  const hook = realOr(fileURLToPath(hookUrl));
  const dir = dirname(hook);
  if (basename(dir) === "hooks" && basename(dirname(dir)) === ".claude") {
    return false;
  }
  return isInside(hook, realOr(root));
}

/**
 * True when the project at `root` asked for groundwork's guards: it carries
 * the groundwork lock, or its shared `.claude/settings.json` sets
 * `enabledPlugins["groundwork@monte3l"]` to `true`, which is how an adopted
 * project, which has no lock, turns them on. A user's own settings and
 * `.claude/settings.local.json` never count: they say what one person
 * installed, not what the project asked for. A settings file that is missing
 * or does not parse asks for nothing.
 *
 * @param {string} root
 * @returns {boolean}
 */
export function projectOptedIn(root) {
  if (existsSync(join(root, LOCK_PATH))) return true;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(root, SHARED_SETTINGS), "utf8"));
  } catch {
    return false;
  }
  const enabled =
    parsed !== null && typeof parsed === "object"
      ? parsed.enabledPlugins
      : undefined;
  return (
    enabled !== null &&
    typeof enabled === "object" &&
    Object.hasOwn(enabled, PLUGIN_ID) &&
    enabled[PLUGIN_ID] === true
  );
}

/** Every string anywhere inside a parsed JSON value. */
function strings(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when a settings `matcher` covers `toolName`: no matcher, `""` or `*`
 * matches everything; otherwise the matcher is a regular expression over the
 * whole tool name, as Claude Code reads it. An unreadable matcher, or no tool
 * name to test, counts as covering, so a doubt keeps the project's copy in
 * charge rather than running both.
 */
function matcherCovers(matcher, toolName) {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  if (typeof matcher !== "string" || typeof toolName !== "string") return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test(toolName);
  } catch {
    return true;
  }
}

/**
 * True when the project's settings register its own copy of the hook named
 * `fileName`: a `command` or `args` string naming `.claude/hooks/<fileName>`
 * as a whole path segment, in an entry of the payload's event whose matcher
 * covers the payload's tool. With no event given, any event counts. A
 * settings file that is missing or does not parse registers nothing.
 *
 * @param {string} root
 * @param {string} fileName
 * @param {string} [event] The payload's `hook_event_name`.
 * @param {string} [toolName] The payload's `tool_name`.
 * @returns {boolean}
 */
export function registersOwnCopy(root, fileName, event, toolName) {
  const needle = new RegExp(
    `(?:^|[\\s"'/])\\.claude/hooks/${escapeRegExp(fileName)}(?:["'\\s]|$)`,
  );
  for (const rel of SETTINGS_FILES) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(join(root, rel), "utf8"));
    } catch {
      continue;
    }
    const hooks =
      parsed !== null && typeof parsed === "object" ? parsed.hooks : undefined;
    if (hooks === null || typeof hooks !== "object") continue;
    for (const [name, entries] of Object.entries(hooks)) {
      if (event !== undefined && name !== event) continue;
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (entry === null || typeof entry !== "object") continue;
        if (!matcherCovers(entry.matcher, toolName)) continue;
        const named = strings(entry.hooks).some((text) =>
          needle.test(text.replace(/\\/g, "/")),
        );
        if (named) return true;
      }
    }
  }
  return false;
}

/**
 * The first directory from `start` upwards that holds the lock, found without
 * git, so a git that cannot answer does not hide a groundwork project. The
 * walk stops at the first directory with a `.git` entry (a repository or
 * worktree root), so a lock in some unrelated directory above the repository
 * never counts.
 */
function lockAbove(start) {
  for (let dir = realOr(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, LOCK_PATH))) return dir;
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) {
      return undefined;
    }
  }
}

/**
 * The one directory whose settings this session loaded, so the only one whose
 * registered hooks run: `CLAUDE_PROJECT_DIR`, or the worktree `cwd` is in when
 * that is unset. Another checkout of the same repository may register a copy
 * this session never loaded, such as a branch from before the copies moved to
 * the plugin.
 */
function sessionRoot(cwd, env) {
  const dir = env.CLAUDE_PROJECT_DIR;
  return typeof dir === "string" && dir !== ""
    ? realOr(dir)
    : worktreeRoot(cwd);
}

/**
 * Why a hook should stand down, or null when it should run.
 *
 * A project's own copy always runs. A plugin's copy stands down in a
 * repository that did not opt in (`projectOptedIn`: the groundwork lock, or
 * the plugin enabled in the shared settings), because the plugin is installed
 * for the user, not for one project, and must not police other projects, and
 * where the project has its own copy of the same hook and registers it for the
 * same event and tool (Claude Code runs a plugin's handler and a settings
 * handler separately, so both would fire). A registration whose file is gone
 * does not count: running twice is harmless, and running neither is a missing
 * guard. The opt-in is looked up in the repository the
 * call acts on: for a Write or Edit, the one its target path is in, wherever
 * the session started; for Bash, the one `cwd` is in or any that an absolute
 * path in the command is in. Each counts its worktree, its main checkout and
 * the directories above up to the repository root. The project's own copy is
 * looked up only in the directory whose settings the session loaded
 * (`sessionRoot`).
 *
 * @param {string} hookUrl `import.meta.url` of the hook.
 * @param {unknown} input The hook payload (`cwd`, `hook_event_name`, `tool_name`).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function pluginSkipReason(hookUrl, input, env = process.env) {
  if (!runsFromPlugin(hookUrl, env)) return null;
  const cwd = payloadCwd(input);
  const payload =
    input !== null && typeof input === "object"
      ? /** @type {{ hook_event_name?: unknown, tool_name?: unknown }} */ (
          input
        )
      : {};
  const event =
    typeof payload.hook_event_name === "string"
      ? payload.hook_event_name
      : undefined;
  const toolName =
    typeof payload.tool_name === "string" ? payload.tool_name : undefined;
  // A Write or Edit acts on its target's repository, wherever the session
  // started; a Bash command acts in its cwd and on any absolute path it names.
  const targets = targetDirs(input);
  const lockDirs =
    isBashPayload(input) || targets.length === 0 ? [cwd, ...targets] : targets;
  const optedIn = lockDirs.some((dir) => scopeRoots(dir).some(projectOptedIn));
  if (!optedIn) {
    return `no ${LOCK_PATH}, and no readable ${SHARED_SETTINGS} that enables ${PLUGIN_ID}, in the repository this call acts on`;
  }
  const root = sessionRoot(cwd, env);
  const name = basename(fileURLToPath(hookUrl));
  if (
    existsSync(join(root, ".claude", "hooks", name)) &&
    registersOwnCopy(root, name, event, toolName)
  ) {
    return `the project registers its own .claude/hooks/${name}`;
  }
  return null;
}
