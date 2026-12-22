#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Copies the `/customize` skill's backing modules from `packages/plugin/src/`
 * into `packages/plugin/skills/customize/`, beside `SKILL.md`.
 *
 * The skill reads `kind-facet-map.ts`, `domain-map.ts`, `pack-map.ts` and
 * `plugin-map.ts` "alongside this file, in the same skill directory". The CLI
 * install already puts them there (`packages/cli/src/customize-paths.ts`).
 * A marketplace install loads `packages/plugin` as it is, so the plugin tree
 * needs the same layout. Copying keeps one skill text valid in both installs:
 * `${CLAUDE_PLUGIN_ROOT}` is substituted only in plugin skills, so a path
 * built on it would break the CLI's project-skill copy, which must stay
 * byte-identical to this one (`customize-skill-sync.test.ts`).
 *
 * `src/` stays the canonical, tested source. The copies are real files, never
 * symlinks, because the plugin is installed from a git subfolder.
 * `packages/plugin/tests/customize-skill-files.test.ts` fails on any drift.
 *
 *   node bin/sync-plugin-skill.mjs          write the copies
 *   node bin/sync-plugin-skill.mjs --check  report drift, exit 1 on any
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** The modules the skill reads from its own directory. */
export const SKILL_MODULES = [
  "kind-facet-map.ts",
  "domain-map.ts",
  "pack-map.ts",
  "plugin-map.ts",
];

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIR = "packages/plugin/src";
const TARGET_DIR = "packages/plugin/skills/customize";

/**
 * Lists every copy that is missing or differs from its source.
 *
 * @returns {{ path: string, problem: string }[]}
 */
export function findDrift(root = repoRoot) {
  const drift = [];
  for (const name of SKILL_MODULES) {
    const expected = readFileSync(join(root, SOURCE_DIR, name), "utf8");
    const full = join(root, TARGET_DIR, name);
    if (!existsSync(full)) {
      drift.push({ path: `${TARGET_DIR}/${name}`, problem: "missing" });
    } else if (readFileSync(full, "utf8") !== expected) {
      drift.push({
        path: `${TARGET_DIR}/${name}`,
        problem: `differs from ${SOURCE_DIR}/${name}`,
      });
    }
  }
  return drift;
}

/**
 * Writes every copy that is missing or stale.
 *
 * @returns {string[]} the paths written, relative to the repo root
 */
export function writeSkillModules(root = repoRoot) {
  const touched = [];
  for (const { path } of findDrift(root)) {
    const name = path.slice(TARGET_DIR.length + 1);
    writeFileSync(
      join(root, path),
      readFileSync(join(root, SOURCE_DIR, name), "utf8"),
    );
    touched.push(path);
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
  if (process.argv.includes("--check")) {
    const drift = findDrift();
    if (drift.length > 0) {
      for (const { path, problem } of drift) {
        process.stderr.write(`${path}: ${problem}\n`);
      }
      process.stderr.write(
        `The /customize skill's module copies differ from ${SOURCE_DIR}. Run node bin/sync-plugin-skill.mjs, and never edit ${TARGET_DIR}/*.ts by hand.\n`,
      );
      process.exitCode = 1;
    } else {
      process.stdout.write(`Skill module copies match ${SOURCE_DIR}.\n`);
    }
  } else {
    const touched = writeSkillModules();
    process.stdout.write(
      touched.length === 0
        ? "Skill module copies already current.\n"
        : `${touched.join("\n")}\n`,
    );
  }
}
