#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Copies the baseline's plugin-ready guard hooks from
 * `templates/core/.claude/hooks/` into the groundwork plugin
 * (`packages/plugin/hooks/`), and writes the plugin's `hooks/hooks.json` from
 * the baseline's own registrations in `templates/core/.claude/settings.json`.
 *
 * The plugin is installed from a git subfolder (`packages/plugin` only), so
 * the hooks must be real files inside it, never symlinks. Claude Code does not
 * install a plugin's dependencies when only a pnpm lockfile exists, so every
 * shipped file may import only `node:` built-ins and its sibling `./lib/`
 * helpers; the generator refuses anything else.
 *
 * Only the guards that stand down outside a groundwork project ship here:
 * each calls `pluginSkipReason` from `lib/hook-context.mjs`, which does
 * nothing without `.groundwork/groundwork.lock.json` or when the project
 * registers its own copy. `guard-secret-writes`, `guard-double-background`
 * and `guard-git-push-signed` load that helper dynamically, so a project's
 * copy with no `lib/` still runs.
 *
 * The push guard's helper, `signed-range.mjs`, lives in the baseline's
 * `bin/lib/`, which the plugin does not ship, so it is copied into the
 * plugin's `hooks/lib/` (`BUNDLED_LIB`). The guard tries
 * `../../bin/lib/signed-range.mjs` first and falls back to
 * `./lib/signed-range.mjs`. That first import is dynamic, inside a `try`, and
 * cannot resolve inside the plugin, so it is the one import outside the
 * shipped folder the generator lets through (`OPTIONAL_IMPORTS`).
 *
 *   node bin/sync-plugin-hooks.mjs          write the copies
 *   node bin/sync-plugin-hooks.mjs --check  report drift, exit 1 on any
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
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

/**
 * Helpers from outside `templates/core/.claude/hooks/lib/` that a shipped
 * hook needs, copied into the plugin's `hooks/lib/`: the path inside the
 * plugin's `hooks/`, and the baseline file it is copied from.
 */
export const BUNDLED_LIB = [
  {
    rel: "lib/signed-range.mjs",
    source: "templates/core/bin/lib/signed-range.mjs",
  },
];

/**
 * Imports a shipped file may name although they resolve outside the plugin,
 * keyed by the file's path inside `hooks/`. The generator lets such a
 * specifier through only as a dynamic `import()` in the file named here; a
 * static import of it, or the same specifier in another file, is still
 * refused. That the hook catches the failed import and falls back to a shipped
 * copy is not checked here but by `tests/plugin-hooks.test.ts`, which runs the
 * plugin's copy and expects the helper it bundles.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const OPTIONAL_IMPORTS = {
  "guard-git-push-signed.mjs": ["../../bin/lib/signed-range.mjs"],
};

const SOURCE_DIR = "templates/core/.claude/hooks";
const SOURCE_SETTINGS = "templates/core/.claude/settings.json";
export const TARGET_DIR = "packages/plugin/hooks";
const PROJECT_PREFIX = "${CLAUDE_PROJECT_DIR}/.claude/hooks/";
const PLUGIN_PREFIX = "${CLAUDE_PLUGIN_ROOT}/hooks/";

/** The repository root, two levels above this file. */
export function defaultRoot() {
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

/**
 * Every module specifier a file imports, statically or dynamically.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function importSpecifiers(source) {
  return imports(source).map(({ specifier }) => specifier);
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

/**
 * The plugin's `hooks.json` value: the baseline's registrations of the
 * shipped hooks, in the same events, matchers and order, pointed at the
 * plugin's copy. Entries left with no shipped hook are dropped.
 *
 * @param {unknown} settings The parsed baseline `settings.json`.
 * @param {readonly string[]} [names]
 */
export function pluginHooksJson(settings, names = PLUGIN_HOOKS) {
  const shipped = new Set(names.map((name) => `${PROJECT_PREFIX}${name}`));
  const events = /** @type {{ hooks?: Record<string, any[]> }} */ (settings)
    .hooks;
  if (events === undefined || events === null || typeof events !== "object") {
    throw new Error(`${SOURCE_SETTINGS} has no hooks block`);
  }
  /** @type {Record<string, unknown[]>} */
  const out = {};
  const registered = new Set();
  for (const [event, entries] of Object.entries(events)) {
    const kept = [];
    for (const entry of entries) {
      const handlers = (entry.hooks ?? []).filter(
        (handler) =>
          Array.isArray(handler.args) && shipped.has(handler.args[0]),
      );
      if (handlers.length === 0) continue;
      kept.push({
        ...entry,
        hooks: handlers.map((handler) => {
          registered.add(handler.args[0]);
          return {
            ...handler,
            args: [
              handler.args[0].replace(PROJECT_PREFIX, PLUGIN_PREFIX),
              ...handler.args.slice(1),
            ],
          };
        }),
      });
    }
    if (kept.length > 0) out[event] = kept;
  }
  const missing = [...shipped].filter((arg) => !registered.has(arg));
  if (missing.length > 0) {
    throw new Error(
      `${SOURCE_SETTINGS} does not register ${missing.map((arg) => arg.slice(PROJECT_PREFIX.length)).join(", ")}`,
    );
  }
  return { hooks: out };
}

/**
 * Every file the plugin's `hooks/` must hold, keyed by its path relative to
 * that folder, with its expected content. `hooks.json` is compared as JSON,
 * so Prettier may reformat it.
 *
 * @param {string} [root]
 * @returns {Map<string, string>}
 */
export function planPluginHooks(root = defaultRoot()) {
  const source = join(root, SOURCE_DIR);
  const plan = new Map();
  const problems = [];
  const libNames = readdirSync(join(source, "lib"))
    .filter((name) => name.endsWith(".mjs"))
    .sort();
  const files = [
    ...PLUGIN_HOOKS.map((name) => ({
      rel: name,
      from: `${SOURCE_DIR}/${name}`,
      inLib: false,
    })),
    ...libNames.map((name) => ({
      rel: `lib/${name}`,
      from: `${SOURCE_DIR}/lib/${name}`,
      inLib: true,
    })),
    ...BUNDLED_LIB.map(({ rel, source: from }) => ({ rel, from, inLib: true })),
  ];
  for (const { rel, from, inLib } of files) {
    if (plan.has(rel)) {
      problems.push(`${from} would replace another file's copy at ${rel}`);
      continue;
    }
    const text = readFileSync(join(root, from), "utf8");
    const optional = OPTIONAL_IMPORTS[rel] ?? [];
    for (const { specifier, dynamic } of imports(text)) {
      if (dynamic && optional.includes(specifier)) continue;
      const problem = importProblem(specifier, inLib);
      if (problem !== null) problems.push(`${from} ${problem}`);
    }
    plan.set(rel, text);
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const settings = JSON.parse(
    readFileSync(join(root, SOURCE_SETTINGS), "utf8"),
  );
  plan.set(
    "hooks.json",
    `${JSON.stringify(pluginHooksJson(settings), null, 2)}\n`,
  );
  return plan;
}

/** Every file under `dir`, as paths relative to it. */
function listFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory()
      ? listFiles(full, base)
      : [relative(base, full).split("\\").join("/")];
  });
}

function sameJson(a, b) {
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
  } catch {
    // An unparsable hooks.json is drift; the caller reports it as changed.
    return false;
  }
}

/**
 * How the plugin's `hooks/` differs from the plan: a file that is missing,
 * changed or not planned. Empty when the copies are current.
 *
 * @param {string} [root]
 * @returns {{ path: string, problem: "missing" | "changed" | "extra" }[]}
 */
export function findDrift(root = defaultRoot()) {
  const plan = planPluginHooks(root);
  const target = join(root, TARGET_DIR);
  const drift = [];
  for (const [rel, expected] of plan) {
    const path = `${TARGET_DIR}/${rel}`;
    const full = join(target, rel);
    if (!existsSync(full)) {
      drift.push({ path, problem: "missing" });
      continue;
    }
    const actual = readFileSync(full, "utf8");
    const same =
      rel === "hooks.json" ? sameJson(actual, expected) : actual === expected;
    if (!same) drift.push({ path, problem: "changed" });
  }
  for (const rel of listFiles(target)) {
    if (!plan.has(rel))
      drift.push({ path: `${TARGET_DIR}/${rel}`, problem: "extra" });
  }
  return drift;
}

/**
 * Writes the plan into the plugin's `hooks/`, removing any file it does not
 * list. A `hooks.json` that already matches as JSON is left as it is.
 *
 * @param {string} [root]
 * @returns {string[]} The paths written or removed.
 */
export function writePluginHooks(root = defaultRoot()) {
  const plan = planPluginHooks(root);
  const target = join(root, TARGET_DIR);
  const touched = [];
  for (const rel of listFiles(target)) {
    if (!plan.has(rel)) {
      rmSync(join(target, rel));
      touched.push(`${TARGET_DIR}/${rel}`);
    }
  }
  for (const [rel, expected] of plan) {
    const full = join(target, rel);
    const current = existsSync(full) ? readFileSync(full, "utf8") : undefined;
    const same =
      current !== undefined &&
      (rel === "hooks.json"
        ? sameJson(current, expected)
        : current === expected);
    if (same) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, expected);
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
  const check = process.argv.includes("--check");
  if (check) {
    const drift = findDrift();
    if (drift.length > 0) {
      for (const { path, problem } of drift) {
        process.stderr.write(`${path}: ${problem}\n`);
      }
      process.stderr.write(
        "The plugin's hook copies differ from templates/core. Run node bin/sync-plugin-hooks.mjs, and never edit packages/plugin/hooks/ by hand.\n",
      );
      process.exitCode = 1;
    } else {
      process.stdout.write("Plugin hook copies match templates/core.\n");
    }
  } else {
    const touched = writePluginHooks();
    process.stdout.write(
      touched.length === 0
        ? "Plugin hook copies already current.\n"
        : `${touched.join("\n")}\n`,
    );
  }
}
