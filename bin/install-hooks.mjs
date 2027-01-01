#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `prepare`: installs the lefthook git hooks only when they are missing or
 * outdated. Some sandboxes keep `.git/hooks` read-only, and `lefthook install`
 * then fails even when it has nothing to write, which breaks `pnpm install`.
 * This script renders the hooks into a temporary repository first, compares
 * them with the installed ones, and runs the real install only on a difference.
 *
 * `lefthook check-install` is not enough: it compares only a checksum of the
 * config, so it still reports "installed" after a hook file is deleted. That
 * checksum is not compared here: a hook reads the config each time it runs, so
 * a config change that alters no hook file needs no install.
 */
import process from "node:process";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

let lefthook;
try {
  lefthook = createRequire(import.meta.url).resolve("lefthook/bin/index.js");
} catch (error) {
  console.error(
    `install-hooks: cannot find lefthook; run pnpm install first (${String(error)})`,
  );
  process.exit(1);
}

/** Runs the real install with inherited output and exits with its status. */
function install() {
  const r = spawnSync(process.execPath, [lefthook, "install"], {
    stdio: "inherit",
  });
  if (r.error) {
    console.error(`install-hooks: lefthook did not start: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status === null) {
    console.error(`install-hooks: lefthook was killed by ${String(r.signal)}`);
    process.exit(1);
  }
  process.exit(r.status);
}

/**
 * Runs a command and returns its trimmed stdout, or throws with its stderr.
 * @param {string} cmd
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 */
function run(cmd, args, env = process.env, cwd = undefined) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    // lefthook reports some errors on stdout.
    const output = `${r.stderr}${r.stdout}`.trim();
    throw new Error(
      `${cmd} ${args.join(" ")} ended with ${String(r.status ?? r.signal)}: ${output}`,
    );
  }
  return r.stdout.trim();
}

// Linked worktrees share one hooks folder, so the absolute lefthook path in a
// hook names whichever clone installed last, and the hook falls back to the
// current checkout's lefthook when that clone is gone. Only the part before
// /node_modules/ is ignored: in a pnpm layout what follows carries the lefthook
// version, so an upgrade still counts as outdated.
const CLONE_PATH =
  /^(\s*(?:elif )?)(?:\/|[A-Za-z]:[\\/]).*?(?=[\\/]node_modules[\\/])/gm;
/** @param {string} text */
const normalize = (text) => text.replace(CLONE_PATH, "$1<clone>");

/**
 * Renders the hooks into a temporary repository and returns them by name.
 * @param {string} root
 * @returns {Map<string, string>}
 */
function render(root) {
  const tmp = mkdtempSync(join(tmpdir(), "install-hooks-"));
  try {
    const env = {
      ...process.env,
      GIT_DIR: join(tmp, ".git"),
      GIT_WORK_TREE: root,
    };
    delete env.GIT_COMMON_DIR;
    delete env.GIT_INDEX_FILE;
    run("git", ["init", "--quiet", "--template="], env);
    run(process.execPath, [lefthook, "install"], env, root);
    const dir = join(tmp, ".git", "hooks");
    return new Map(
      readdirSync(dir).map((name) => [
        name,
        readFileSync(join(dir, name), "utf8"),
      ]),
    );
  } finally {
    // A leftover folder must not hide the result of the check.
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch (error) {
      console.error(
        `install-hooks: could not remove ${tmp} (${String(error)})`,
      );
    }
  }
}

/**
 * Whether every rendered hook is installed, executable and unchanged.
 * @param {Map<string, string>} rendered
 * @param {string} hooks
 * @returns {boolean}
 */
function isCurrent(rendered, hooks) {
  if (rendered.size === 0) return false;
  for (const [name, text] of rendered) {
    const path = join(hooks, name);
    let stat;
    try {
      stat = statSync(path);
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
    if (!stat.isFile()) return false;
    if (process.platform !== "win32" && (stat.mode & 0o111) === 0) return false;
    if (normalize(readFileSync(path, "utf8")) !== normalize(text)) return false;
  }
  return true;
}

let current;
try {
  const root = run("git", ["rev-parse", "--show-toplevel"]);
  const hooks = run("git", [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "hooks",
  ]);
  current = isCurrent(render(root), hooks);
} catch (error) {
  console.error(
    `install-hooks: could not check the hooks, installing them (${error instanceof Error ? error.message : String(error)})`,
  );
  install();
}
if (current) {
  console.log("git hooks are already current");
} else {
  install();
}
