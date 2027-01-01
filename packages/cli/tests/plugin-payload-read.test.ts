// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `readCustomizeSkillPayload` (`../src/plugin.js`) reads the /customize
 * skill's source files and nothing else: the CLI no longer installs it. A
 * genuinely ABSENT file is reported as "missing", but a file that EXISTS and
 * is merely unreadable keeps its raw errno (`EACCES`) in the message and the
 * `cause` -- it must never be misreported as "missing".
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  chmodSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginDir, readCustomizeSkillPayload } from "../src/plugin.js";
import { CUSTOMIZE_SKILL_FILE_NAMES } from "../src/customize-paths.js";
import { chmodIneffective } from "./chmod-ineffective.js";

const STEP_FILES = [
  "step-0-reconcile.md",
  "step-3-round-1.md",
  "pack-install.md",
  "add-pack.md",
  "update.md",
];

function writeSourceFixture(sourceDir: string): void {
  mkdirSync(join(sourceDir, "skills", "customize"), { recursive: true });
  mkdirSync(join(sourceDir, "src"), { recursive: true });
  writeFileSync(
    join(sourceDir, "skills", "customize", "SKILL.md"),
    "---\nname: customize\n---\n# customize\n",
  );
  writeFileSync(
    join(sourceDir, "src", "kind-facet-map.ts"),
    "export const x = 1;\n",
  );
  writeFileSync(
    join(sourceDir, "src", "domain-map.ts"),
    "export const y = 2;\n",
  );
  writeFileSync(join(sourceDir, "src", "pack-map.ts"), "export const z = 3;\n");
  writeFileSync(
    join(sourceDir, "src", "plugin-map.ts"),
    "export const w = 4;\n",
  );
  for (const stepName of STEP_FILES) {
    writeFileSync(
      join(sourceDir, "skills", "customize", stepName),
      `# ${stepName}\n`,
    );
  }
}

describe("readCustomizeSkillPayload", () => {
  let sourceDir: string;

  beforeEach(() => {
    sourceDir = mkdtempSync(join(tmpdir(), "plugin-payload-source-"));
    writeSourceFixture(sourceDir);
  });

  afterEach(() => {
    const skillMdPath = join(sourceDir, "skills", "customize", "SKILL.md");
    if (existsSync(skillMdPath)) {
      chmodSync(skillMdPath, 0o644);
    }
    rmSync(sourceDir, { recursive: true, force: true });
  });

  it("returns every payload file with its name and bytes", () => {
    const payload = readCustomizeSkillPayload(sourceDir);

    expect(payload.map((file) => file.name).sort()).toEqual(
      [...CUSTOMIZE_SKILL_FILE_NAMES].sort(),
    );
    const byName = new Map(payload.map((file) => [file.name, file.bytes]));
    expect(byName.get("SKILL.md")?.toString("utf8")).toBe(
      "---\nname: customize\n---\n# customize\n",
    );
    expect(byName.get("domain-map.ts")?.toString("utf8")).toBe(
      "export const y = 2;\n",
    );
    expect(byName.get("update.md")?.toString("utf8")).toBe("# update.md\n");
  });

  it("reads the real plugin payload when no source directory is passed", () => {
    const payload = readCustomizeSkillPayload();
    expect(payload).toHaveLength(CUSTOMIZE_SKILL_FILE_NAMES.length);
    expect(typeof pluginDir()).toBe("string");
  });

  it("writes nothing into the source directory", () => {
    expect(() => readCustomizeSkillPayload(sourceDir)).not.toThrow();
    expect(existsSync(join(sourceDir, ".claude"))).toBe(false);
  });

  it.skipIf(chmodIneffective)(
    "keeps EACCES in the message and cause, rather than reporting the file as missing",
    () => {
      const skillMdPath = join(sourceDir, "skills", "customize", "SKILL.md");
      chmodSync(skillMdPath, 0o000);

      let thrown: unknown;
      try {
        readCustomizeSkillPayload(sourceDir);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      const message = (thrown as Error).message;
      expect(message).toContain("could not read the /customize skill's source");
      expect(message).not.toContain("is missing");
      expect(message).toContain(skillMdPath);
      expect(((thrown as Error).cause as NodeJS.ErrnoException).code).toBe(
        "EACCES",
      );
    },
  );

  it("a truly MISSING SKILL.md says 'missing'", () => {
    rmSync(join(sourceDir, "skills", "customize", "SKILL.md"), {
      force: true,
    });

    expect(() => readCustomizeSkillPayload(sourceDir)).toThrow(/is missing/);
  });

  it.each([
    "kind-facet-map.ts",
    "domain-map.ts",
    "pack-map.ts",
    "plugin-map.ts",
  ])("a missing data file %s throws the 'is missing' error", (dataName) => {
    rmSync(join(sourceDir, "src", dataName));

    expect(() => readCustomizeSkillPayload(sourceDir)).toThrow(/is missing/);
  });

  it.each(STEP_FILES)(
    "a missing %s throws the 'is missing' error naming its path under skills/customize/",
    (stepName) => {
      const stepPath = join(sourceDir, "skills", "customize", stepName);
      rmSync(stepPath, { force: true });

      let thrown: unknown;
      try {
        readCustomizeSkillPayload(sourceDir);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toContain("is missing");
      expect((thrown as Error).message).toContain(stepPath);
    },
  );

  it("reads a step file from skills/customize/, never from src/", () => {
    const stepName = "step-0-reconcile.md";
    rmSync(join(sourceDir, "skills", "customize", stepName), { force: true });
    writeFileSync(join(sourceDir, "src", stepName), "# decoy\n");

    expect(() => readCustomizeSkillPayload(sourceDir)).toThrow(/is missing/);
  });
});
