#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Keeps the groundwork plugin's guard hooks (`packages/plugin/hooks/`) fit to
 * ship. The guards live there and nowhere else since 2.0.0: `templates/core`
 * no longer carries a copy.
 *
 * One helper has two homes. `lib/protected-paths.mjs` decides what counts as
 * a source or test path, for the plugin's guards and also for the baseline's
 * own `post-edit-verify.mjs` and the `worktrees` pack, so the baseline keeps
 * it and this script copies it into the plugin (`SHARED_LIB`).
 *
 * The plugin is installed from a git subfolder (`packages/plugin` only), so
 * its hooks must be real files inside it, never symlinks. Claude Code does not
 * install a plugin's dependencies when only a pnpm lockfile exists, so every
 * shipped file may import only `node:` built-ins and its sibling `./lib/`
 * helpers; `findProblems` reports anything else, a `hooks.json` that does not
 * register exactly the shipped guards, and a stray or missing file.
 *
 * The push guard tries `../../bin/lib/signed-range.mjs` first, which exists
 * only beside a project's own copy, and falls back to
 * `./lib/signed-range.mjs`. That dynamic import inside a `try` is the one
 * import outside the shipped folder that is let through (`OPTIONAL_IMPORTS`).
 *
 *   node bin/sync-plugin-hooks.mjs          copy the shared helper, then check
 *   node bin/sync-plugin-hooks.mjs --check  only check; exit 1 on any problem
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** The guards the plugin ships, each gated by `pluginSkipReason`. */
export const PLUGIN_HOOKS = [
  "guard-branch-isolation.mjs",
  "guard-double-background.mjs",
  "guard-git-push-signed.mjs",
  "guard-hub-src-writes.mjs",
  "guard-js-extension.mjs",
  "guard-no-commonjs.mjs",
  "guard-protected-paths.mjs",
  "guard-readonly-bash.mjs",
  "guard-secret-writes.mjs",
];

/** The helpers the guards import, inside the plugin's `hooks/`. */
export const PLUGIN_LIB = [
  "lib/agent-roster.mjs",
  "lib/hook-context.mjs",
  "lib/protected-paths.mjs",
  "lib/signed-range.mjs",
];

/**
 * Helpers the baseline owns and the plugin ships a copy of: the path inside
 * the plugin's `hooks/`, and the baseline file it is copied from.
 */
export const SHARED_LIB = [
  {
    rel: "lib/protected-paths.mjs",
    source: "templates/core/.claude/hooks/lib/protected-paths.mjs",
  },
];

/**
 * Imports a shipped file may name although they resolve outside the plugin,
 * keyed by the file's path inside `hooks/`. Such a specifier is let through
 * only as a dynamic `import()` in the file named here; a static import of it,
 * or the same specifier in another file, is still a problem. That the hook
 * catches the failed import and falls back to a shipped copy is not checked
 * here but by `tests/plugin-hooks.test.ts`, which runs the plugin's copy.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const OPTIONAL_IMPORTS = {
  "guard-git-push-signed.mjs": ["../../bin/lib/signed-range.mjs"],
};

export const TARGET_DIR = "packages/plugin/hooks";
const HOOKS_JSON = "hooks.json";
const PLUGIN_PREFIX = "${CLAUDE_PLUGIN_ROOT}/hooks/";

/** The repository root, two levels above this file. */
export function defaultRoot() {
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

/**
 * Every import a file makes, and whether it is a dynamic `import()`.
 *
 * @param {string} source
 * @returns {{ specifier: string, dynamic: boolean }[]}
 */
export function imports(source) {
  // Block comments and whole-line `//` comments are dropped first, so an
  // example in a comment is not read as an import.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const found = [];
  const patterns = [
    {
      pattern: /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
      dynamic: false,
    },
    {
      pattern: /^\s*export\s+[^"';]*?\s+from\s+["']([^"']+)["']/gm,
      dynamic: false,
    },
    { pattern: /\bimport\(\s*["']([^"']+)["']\s*\)/g, dynamic: true },
  ];
  for (const { pattern, dynamic } of patterns) {
    for (const match of code.matchAll(pattern)) {
      found.push({ specifier: match[1], dynamic });
    }
  }
  return found;
}

/**
 * Why `specifier` cannot ship in the plugin, or null when it can: only a
 * `node:` built-in, or a sibling module inside the shipped folder.
 *
 * @param {string} specifier
 * @param {boolean} inLib The importing file sits in `lib/`.
 * @returns {string | null}
 */
export function importProblem(specifier, inLib) {
  if (specifier.startsWith("node:")) return null;
  const allowed = inLib ? /^\.\/[\w-]+\.mjs$/ : /^\.\/lib\/[\w-]+\.mjs$/;
  if (allowed.test(specifier)) return null;
  return `imports "${specifier}": only node: built-ins and ${inLib ? "./" : "./lib/"} siblings can ship in the plugin`;
}

/** Every file under `dir`, as `/`-separated paths relative to it. */
function listFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory()
      ? listFiles(full, base)
      : [relative(base, full).split("\\").join("/")];
  });
}

/** What is wrong with the registrations in `text` (the plugin's hooks.json). */
function registrationProblems(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return ["is not valid JSON"];
  }
  const args = Object.values(parsed?.hooks ?? {})
    .flat()
    .flatMap((entry) => entry?.hooks ?? [])
    .map((handler) => String(handler?.args?.[0]));
  const shipped = new Set(
    PLUGIN_HOOKS.map((name) => `${PLUGIN_PREFIX}${name}`),
  );
  return [
    ...[...shipped]
      .filter((arg) => !args.includes(arg))
      .map((arg) => `does not register ${arg.slice(PLUGIN_PREFIX.length)}`),
    ...args
      .filter((arg) => !shipped.has(arg))
      .map((arg) => `registers ${arg}, which the plugin does not ship`),
  ];
}

/**
 * Everything that would stop the plugin's `hooks/` from working once
 * installed, or that let its shared helper drift from the baseline's. Empty
 * when it is fit to ship.
 *
 * @param {string} [root]
 * @returns {{ path: string, problem: string }[]}
 */
export function findProblems(root = defaultRoot()) {
  const target = join(root, TARGET_DIR);
  const expected = new Set([...PLUGIN_HOOKS, ...PLUGIN_LIB, HOOKS_JSON]);
  const present = new Set(listFiles(target));
  const shared = new Map(SHARED_LIB.map(({ rel, source }) => [rel, source]));
  const problems = [];
  const report = (rel, problem) =>
    problems.push({ path: `${TARGET_DIR}/${rel}`, problem });
  for (const rel of present) {
    if (!expected.has(rel)) report(rel, "is not a file the plugin ships");
  }
  for (const rel of expected) {
    if (!present.has(rel)) {
      report(rel, "is missing");
      continue;
    }
    const text = readFileSync(join(target, rel), "utf8");
    if (rel === HOOKS_JSON) {
      for (const problem of registrationProblems(text)) report(rel, problem);
      continue;
    }
    const optional = OPTIONAL_IMPORTS[rel] ?? [];
    for (const { specifier, dynamic } of imports(text)) {
      if (dynamic && optional.includes(specifier)) continue;
      const problem = importProblem(specifier, rel.startsWith("lib/"));
      if (problem !== null) report(rel, problem);
    }
    const source = shared.get(rel);
    if (
      source !== undefined &&
      readFileSync(join(root, source), "utf8") !== text
    ) {
      report(rel, `differs from ${source}`);
    }
  }
  return problems;
}

/**
 * Copies each shared helper from the baseline into the plugin.
 *
 * @param {string} [root]
 * @returns {string[]} The paths written.
 */
export function writeSharedLib(root = defaultRoot()) {
  const touched = [];
  for (const { rel, source } of SHARED_LIB) {
    const text = readFileSync(join(root, source), "utf8");
    const full = join(root, TARGET_DIR, rel);
    if (existsSync(full) && readFileSync(full, "utf8") === text) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    touched.push(`${TARGET_DIR}/${rel}`);
  }
  return touched;
}

function isMain() {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    // An argv[1] that does not resolve is not this file being run.
    return false;
  }
}

if (isMain()) {
  if (!process.argv.includes("--check")) {
    for (const path of writeSharedLib()) process.stdout.write(`${path}\n`);
  }
  const problems = findProblems();
  for (const { path, problem } of problems) {
    process.stderr.write(`${path} ${problem}\n`);
  }
  if (problems.length > 0) process.exitCode = 1;
  else process.stdout.write("The plugin's guard hooks are fit to ship.\n");
}
