// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Direct unit coverage for `customize-paths.ts`: the names of the /customize
 * skill's payload files, which `--update` stages under `customize/` and the
 * update planner compares against a project's 1.x copy. The CLI no longer
 * installs the skill, so the install-order and planned-destination helpers are
 * gone, and adopt mode's write scope is `.groundwork/` alone.
 */
import { describe, expect, it } from "vitest";
import * as customizePaths from "../src/customize-paths.js";
import {
  CUSTOMIZE_SKILL_FILE_NAMES,
  CUSTOMIZE_SKILL_STEP_FILE_NAMES,
} from "../src/customize-paths.js";
import { assertAdoptWriteScope } from "../src/main.js";

describe("the step-file payload constants", () => {
  it("CUSTOMIZE_SKILL_STEP_FILE_NAMES names the five step files", () => {
    expect([...CUSTOMIZE_SKILL_STEP_FILE_NAMES]).toEqual([
      "step-0-reconcile.md",
      "step-3-round-1.md",
      "pack-install.md",
      "add-pack.md",
      "update.md",
    ]);
  });

  it("CUSTOMIZE_SKILL_FILE_NAMES holds all ten payload files", () => {
    expect(CUSTOMIZE_SKILL_FILE_NAMES).toHaveLength(10);
    for (const name of [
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
    ]) {
      expect(CUSTOMIZE_SKILL_FILE_NAMES).toContain(name);
    }
  });
});

describe("the install-time helpers are gone", () => {
  it.each([
    "plannedCustomizeSkillPaths",
    "CUSTOMIZE_SKILL_WRITE_ORDER",
    "GROUNDWORK_DEST_SEGMENTS",
  ])("no longer exports %s", (name) => {
    expect(Object.hasOwn(customizePaths, name)).toBe(false);
  });
});

describe("assertAdoptWriteScope allows only .groundwork/", () => {
  const targetDir = "/work/app";

  it.each(CUSTOMIZE_SKILL_FILE_NAMES)(
    "rejects the old install destination .claude/skills/customize/%s",
    (name) => {
      expect(() =>
        assertAdoptWriteScope(targetDir, [`.claude/skills/customize/${name}`]),
      ).toThrow();
    },
  );

  it("accepts a path under .groundwork/", () => {
    expect(() =>
      assertAdoptWriteScope(targetDir, [".groundwork/adoption-report.md"]),
    ).not.toThrow();
  });
});
