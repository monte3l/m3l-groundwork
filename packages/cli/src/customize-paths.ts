// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The `/customize` skill's payload file names, and where a 1.x release
 * installed a copy of it in a project, owned in one place. The CLI no longer
 * installs the skill (the groundwork plugin ships it); `--update` stages the
 * payload and judges a project's old copy by these names. Pure data, no I/O.
 */

/**
 * The skill's entry file: it lives under the plugin source's
 * `skills/customize/` beside {@link CUSTOMIZE_SKILL_STEP_FILE_NAMES} (the
 * backing-data files live under its `src/`), and it is the one payload file
 * whose presence makes Claude Code load the skill.
 *
 * @example
 * ```ts
 * import { CUSTOMIZE_SKILL_ENTRY_FILE } from "./customize-paths.js";
 *
 * CUSTOMIZE_SKILL_ENTRY_FILE; // "SKILL.md"
 * ```
 */
export const CUSTOMIZE_SKILL_ENTRY_FILE = "SKILL.md";

/** The backing-data payload files, all sourced from the plugin's `src/`. */
const CUSTOMIZE_SKILL_DATA_FILE_NAMES = [
  "kind-facet-map.ts",
  "domain-map.ts",
  "pack-map.ts",
  "plugin-map.ts",
] as const;

/**
 * The step files `SKILL.md` delegates to (Step 0's adopt-mode reconcile,
 * Step 3's Round 1, the staged-pack install procedure Round 1 follows, the
 * scoped `add-pack` procedure that follows it too, and the `update`
 * procedure that applies a staged update), sourced from the plugin's
 * `skills/customize/` beside {@link CUSTOMIZE_SKILL_ENTRY_FILE}.
 *
 * @example
 * ```ts
 * import { CUSTOMIZE_SKILL_STEP_FILE_NAMES } from "./customize-paths.js";
 *
 * CUSTOMIZE_SKILL_STEP_FILE_NAMES[0]; // "step-0-reconcile.md"
 * ```
 */
export const CUSTOMIZE_SKILL_STEP_FILE_NAMES: readonly [
  "step-0-reconcile.md",
  "step-3-round-1.md",
  "pack-install.md",
  "add-pack.md",
  "update.md",
] = [
  "step-0-reconcile.md",
  "step-3-round-1.md",
  "pack-install.md",
  "add-pack.md",
  "update.md",
] as const;

/**
 * Every payload file's name inside a copy of the skill.
 *
 * @example
 * ```ts
 * import { CUSTOMIZE_SKILL_FILE_NAMES } from "./customize-paths.js";
 *
 * CUSTOMIZE_SKILL_FILE_NAMES.includes("SKILL.md"); // true
 * ```
 */
export const CUSTOMIZE_SKILL_FILE_NAMES: readonly [
  "SKILL.md",
  "kind-facet-map.ts",
  "domain-map.ts",
  "pack-map.ts",
  "plugin-map.ts",
  "step-0-reconcile.md",
  "step-3-round-1.md",
  "pack-install.md",
  "add-pack.md",
  "update.md",
] = [
  CUSTOMIZE_SKILL_ENTRY_FILE,
  ...CUSTOMIZE_SKILL_DATA_FILE_NAMES,
  ...CUSTOMIZE_SKILL_STEP_FILE_NAMES,
] as const;

/**
 * Where a 1.x release installed its copy of the skill in a project, as path
 * segments relative to the project root.
 *
 * @example
 * ```ts
 * import { join } from "node:path";
 * import { CLAUDE_DEST_SEGMENTS } from "./customize-paths.js";
 *
 * join(...CLAUDE_DEST_SEGMENTS); // ".claude/skills/customize"
 * ```
 */
export const CLAUDE_DEST_SEGMENTS = [".claude", "skills", "customize"] as const;
