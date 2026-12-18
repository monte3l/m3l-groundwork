// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Where a guard hook runs, and whether it should run at all. Shared by every
 * `guard-*.mjs` hook so a hook works the same from the project's own
 * `.claude/hooks/` and from a Claude Code plugin's copy.
 *
 * Two questions, answered from the payload's `cwd` rather than only from
 * `CLAUDE_PROJECT_DIR`, which is the directory the session started in and does
 * not follow a session into a linked worktree:
 *
 *  - `projectRoots(cwd)`: the directories a guard scopes an absolute path to.
 *  - `pluginSkipReason(hookUrl, input)`: why a plugin's copy of a hook stands
 *    down, or null when it runs. A project's own copy never stands down.
 *
 * Nothing here reads stdin or exits. The one thing printed is a stderr line
 * when git itself cannot run, because the scope then falls back to `cwd`.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** The lock every groundwork-managed project carries, relative to its root. */
export const LOCK_PATH = ".groundwork/groundwork.lock.json";

/** Settings files that can register a project's own copy of a hook. */
const SETTINGS_FILES = [".claude/settings.json", ".claude/settings.local.json"];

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
 * Every directory a guard scopes an absolute path to: `projectRoot(cwd)`, and
 * `CLAUDE_PROJECT_DIR` when Claude Code sets it. A path inside any of them is
 * in the project. Keeping the session's project directory means a `cwd` in a
 * sibling worktree, a submodule or another repository never narrows what the
 * guard covered before; adding the `cwd`'s repository is what lets a plugin's
 * copy, or a session that moved into a worktree, guard where it works.
 *
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function projectRoots(cwd, env = process.env) {
  const roots = [projectRoot(cwd)];
  const sessionDir = env.CLAUDE_PROJECT_DIR;
  if (typeof sessionDir === "string" && sessionDir !== "") {
    roots.push(realOr(sessionDir));
  }
  return [...new Set(roots)];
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
 * Why a hook should stand down, or null when it should run.
 *
 * A project's own copy always runs. A plugin's copy stands down in a
 * repository with no groundwork lock (the plugin is installed for the user,
 * not for one project, and must not police projects that never opted in), and
 * where the project registers its own copy of the same hook for the same event
 * and tool (Claude Code runs a plugin's handler and a settings handler
 * separately, so both would fire). The lock is looked up in the worktree `cwd`
 * is in, the main checkout, and every directory above `cwd`; the settings in
 * the worktree and the main checkout.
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
  const lockRoot = lockAbove(cwd);
  const roots = [
    ...new Set(
      [worktreeRoot(cwd), projectRoot(cwd), lockRoot].filter(
        (root) => root !== undefined,
      ),
    ),
  ];
  if (!roots.some((root) => existsSync(join(root, LOCK_PATH)))) {
    return `no ${LOCK_PATH} in this repository`;
  }
  const name = basename(fileURLToPath(hookUrl));
  if (roots.some((root) => registersOwnCopy(root, name, event, toolName))) {
    return `the project registers its own .claude/hooks/${name}`;
  }
  return null;
}
