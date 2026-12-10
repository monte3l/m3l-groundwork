// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderReport } from "../src/report.js";
import { CAP_LIMITS } from "../src/caps.js";
import type { Inventory } from "../src/inventory.js";
import type { HarnessGrade } from "../src/harness/types.js";
import type { ToolchainGrade } from "../src/toolchain/types.js";
import type { ProjectSurvey } from "../src/survey/survey.js";

function baseSurvey(overrides: Partial<ProjectSurvey> = {}): ProjectSurvey {
  return {
    shape: {
      packageManager: "pnpm",
      monorepoTool: "none",
      workspaceGlobs: [],
      moduleType: "module",
      typescriptVersion: "^5.4.0",
      nodeVersionPin: { source: ".node-version", value: "20" },
      sourceLayout: "src",
      testPlacement: "colocated",
      kindEvidence: {
        hasExportsMap: true,
        hasBinField: false,
        hasMainField: false,
        frameworkDeps: [],
      },
    },
    toolchain: {
      tsconfig: {
        files: ["tsconfig.json"],
        effectiveFlags: { strict: false },
        parsed: true,
      },
      eslint: {
        configFile: ".eslintrc.cjs",
        flat: false,
        referencedPlugins: [],
      },
      testRunner: { tool: "jest", configFile: "jest.config.js" },
      formatter: { tool: "unknown", configFile: undefined },
      gitHooks: { manager: "husky", configFile: ".husky", needsReading: true },
      workflows: { files: ["ci.yml"], needsReading: true },
      scripts: { build: "tsc", test: "jest" },
    },
    harness: {
      present: true,
      settingsFile: "settings.json",
      agents: [{ name: "reviewer", model: "sonnet" }],
      skills: [{ name: "my-skill", description: "does a thing" }],
      hooks: ["guard-foo.mjs"],
      rules: [],
      commands: [],
      hasSettingsLocal: false,
      hasClaudeMd: true,
      claudeMdHeadings: ["Title"],
      pluginLayout: null,
    },
    docs: {
      files: [
        {
          path: "/proj/CONTRIBUTING.md",
          sizeBytes: 100,
          headings: ["Contributing"],
        },
      ],
    },
    undetermined: [],
    ...overrides,
  };
}

const TALLY = { checked: 0, failed: 0 };
const CLEAN_GRADE: HarnessGrade = {
  findings: [],
  structural: { checked: 12, failed: 0 },
  rubric: {
    settings: TALLY,
    hooks: { checked: 4, failed: 0 },
    skills: TALLY,
    agents: TALLY,
    rules: TALLY,
    "claude-md": TALLY,
  },
  rubricScore: 1,
};

const CLEAN_TOOLCHAIN_GRADE: ToolchainGrade = {
  findings: [],
  structural: { checked: 9, failed: 0 },
  rubric: {
    tsconfig: { checked: 12, failed: 0 },
    modules: TALLY,
    eslint: TALLY,
    testing: TALLY,
    gates: TALLY,
    deps: TALLY,
  },
  rubricScore: 1,
};

const NO_CONFORMANCE = {
  identical: 0,
  divergent: 0,
  absent: 0,
  divergentFiles: [],
  absentFiles: [],
};

function baseInventory(
  templateRoot: string,
  overrides: Partial<Inventory> = {},
): Inventory {
  return {
    schemaVersion: 1,
    cliVersion: "0.1.0",
    generatedAt: "2026-01-01T00:00:00.000Z",
    modeSignal: "found package.json",
    templateRoot,
    targetDir: "/proj",
    survey: baseSurvey(),
    conflicts: [],
    packs: [],
    harnessGrade: CLEAN_GRADE,
    harnessConformance: NO_CONFORMANCE,
    toolchainGrade: CLEAN_TOOLCHAIN_GRADE,
    toolchainConformance: NO_CONFORMANCE,
    stagedBaseline: {
      dir: ".groundwork/baseline",
      suffix: ".staged",
      files: [],
    },
    stagedPacks: [],
    ...overrides,
  };
}

function basePackSurvey(
  overrides: Partial<Inventory["packs"][number]> = {},
): Inventory["packs"][number] {
  return {
    name: "harness-extras",
    modes: ["fresh", "adopt"],
    budget: { agents: 1, skills: 0, hooks: 3, workflows: 0, scripts: 0 },
    fileConflicts: [],
    wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
    wiringObservations: ["no .claude/settings.json found"],
    adoptNotes: "some note about a gate dependency",
    ...overrides,
  };
}

describe("renderReport", () => {
  let templateRoot: string;

  beforeEach(() => {
    templateRoot = mkdtempSync(join(tmpdir(), "report-template-"));
    mkdirSync(join(templateRoot, ".claude", "agents"), { recursive: true });
    mkdirSync(join(templateRoot, ".claude", "skills"), { recursive: true });
    mkdirSync(join(templateRoot, ".claude", "hooks"), { recursive: true });
    for (const name of [
      "Explore",
      "test-author",
      "code-implementer",
      "code-reviewer",
      "silent-failure-hunter",
    ]) {
      writeFileSync(join(templateRoot, ".claude", "agents", `${name}.md`), "");
    }
    for (const name of [
      "starting-work",
      "writing-commits",
      "creating-prs",
      "finishing-work",
      "triaging-ci",
      "typescript-guidance",
      "harness-guidance",
    ]) {
      mkdirSync(join(templateRoot, ".claude", "skills", name));
    }
    for (let i = 0; i < 10; i++) {
      writeFileSync(
        join(templateRoot, ".claude", "hooks", `hook-${i}.mjs`),
        "",
      );
    }
  });

  afterEach(() => {
    rmSync(templateRoot, { recursive: true, force: true });
  });

  it("renders every section with real content", () => {
    const report = renderReport(baseInventory(templateRoot));

    expect(report).toContain("# Adoption report");
    expect(report).toContain("**Mode:** adopt -- found package.json");
    expect(report).toContain("## Codebase shape");
    expect(report).toContain("Package manager: pnpm");
    expect(report).toContain("## Toolchain enforcement in effect");
    expect(report).toContain("jest.config.js");
    expect(report).toContain("## Existing Claude Code harness");
    expect(report).toContain("reviewer");
    expect(report).toContain("## Harness grade");
    expect(report).toContain("## Human-facing docs & guidelines");
    expect(report).toContain("CONTRIBUTING.md");
    expect(report).toContain("## Baseline caps after a merge (approximate)");
    expect(report).toContain("## What groundwork would change");
    expect(report).toContain("## Could not be determined");
    expect(report).toContain("## Next step");
    expect(report).toContain("/customize");
  });

  function stagedFile(path: string) {
    return { path, staged: `${path}.staged`, sha256: "a".repeat(64) };
  }

  it("warns in the closing paragraph that .groundwork/baseline/'s inert .staged copies may trip a strict license-header check, and suggests a .gitignore line", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        stagedBaseline: {
          dir: ".groundwork/baseline",
          suffix: ".staged",
          files: [stagedFile("eslint.config.js")],
        },
      }),
    );

    expect(report).toContain(".groundwork/baseline/");
    expect(report).toContain(".staged");
    expect(report).toContain("inert copies");
    expect(report).toContain("commit or ignore");
    expect(report).toContain(".gitignore");
    // No separate per-directory ignore line: the one `.groundwork/*` line covers it.
    expect(report).not.toContain("add a `.groundwork/baseline/`");
    expect(report).toMatch(/`\.groundwork\/\*`/);
    // The license-header / "every tracked file" caveat.
    expect(report).toMatch(/license-header|every tracked file/);
  });

  it("does not tell the reader to add separate .groundwork/baseline/ or .groundwork/packs/ ignore lines when both are staged", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        stagedBaseline: {
          dir: ".groundwork/baseline",
          suffix: ".staged",
          files: [stagedFile("eslint.config.js")],
        },
        stagedPacks: [stagedPackFixture()],
      }),
    );
    expect(report).not.toContain("add a `.groundwork/baseline/`");
    expect(report).not.toContain("add a `.groundwork/packs/`");
    expect(report).not.toMatch(/`\.groundwork\/baseline\/` and a/);
    expect(report).toContain("`.groundwork/*`");
  });

  it("closes with one .gitignore recommendation: .groundwork/* plus the two report exceptions, appearing once", () => {
    for (const report of [
      renderReport(baseInventory(templateRoot)),
      renderReport(
        baseInventory(templateRoot, {
          stagedBaseline: {
            dir: ".groundwork/baseline",
            suffix: ".staged",
            files: [stagedFile("eslint.config.js")],
          },
          stagedPacks: [stagedPackFixture()],
        }),
      ),
    ]) {
      expect(report).toContain(".groundwork/*\n");
      expect(report).toContain("!.groundwork/adoption-report.md");
      expect(report).toContain("!.groundwork/customization-report.md");
      expect(report.split(".groundwork/*\n")).toHaveLength(2);
    }
  });

  describe("the .gitignore recommendation", () => {
    const EXPECTED_BLOCK = [
      ".groundwork/*",
      "!.groundwork/adoption-report.md",
      "!.groundwork/customization-report.md",
      "!.groundwork/installed-packs.json",
      "!.groundwork/groundwork.lock.json",
      "!.groundwork/answers.json",
      "!.groundwork/base/",
    ];
    const BLOCK_PATTERN = /```gitignore\n([\s\S]*?)\n```/;

    function gitignoreBlock(markdown: string): string[] {
      const match = BLOCK_PATTERN.exec(markdown);
      expect(match, "a gitignore code block").not.toBeNull();
      return (match?.[1] ?? "").split("\n");
    }

    it("un-ignores the reports, the ledger, the lock, the answers and the base snapshot, in that order", () => {
      const report = renderReport(baseInventory(templateRoot));
      expect(gitignoreBlock(report)).toEqual(EXPECTED_BLOCK);
    });

    it("says in prose, outside the code block, that the ledger is tracked", () => {
      const report = renderReport(baseInventory(templateRoot));
      const prose = report.replace(BLOCK_PATTERN, "");
      expect(prose).toContain("installed-packs.json");
    });

    it("is identical to the block /customize's SKILL.md recommends", () => {
      const skillPath = join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "..",
        "plugin",
        "skills",
        "customize",
        "SKILL.md",
      );
      const skill = readFileSync(skillPath, "utf8");
      expect(gitignoreBlock(skill)).toEqual(
        gitignoreBlock(renderReport(baseInventory(templateRoot))),
      );
    });
  });

  it("tells the reader a clone holds the two reports but no inventory, and to re-run the CLI then /customize", () => {
    const report = renderReport(baseInventory(templateRoot));
    expect(report).toContain("clone");
    expect(report).toContain("re-run");
    expect(report).toContain("/customize");
    expect(report).not.toContain("notices and asks");
  });

  it("reports no harness found when .claude/ is absent", () => {
    const survey = baseSurvey({
      harness: {
        present: false,
        settingsFile: undefined,
        agents: [],
        skills: [],
        hooks: [],
        rules: [],
        commands: [],
        hasSettingsLocal: false,
        hasClaudeMd: false,
        claudeMdHeadings: [],
        pluginLayout: null,
      },
    });
    const report = renderReport(baseInventory(templateRoot, { survey }));
    expect(report).toContain("No `.claude/` directory found");
  });

  it("renders the harness grade as three separate measurements, with findings split by level", () => {
    const grade: HarnessGrade = {
      ...CLEAN_GRADE,
      structural: { checked: 12, failed: 1 },
      rubric: { ...CLEAN_GRADE.rubric, hooks: { checked: 4, failed: 1 } },
      rubricScore: 0.75,
      findings: [
        {
          ruleId: "hook-dangling",
          level: "structural",
          category: "hooks",
          subject: ".claude/hooks/gone.mjs",
          message: "is named by a hook registration but does not exist on disk",
        },
        {
          ruleId: "hook-timeout",
          level: "rubric",
          category: "hooks",
          subject: "PreToolUse hook",
          message: "has no `timeout`",
        },
      ],
    };
    const report = renderReport(
      baseInventory(templateRoot, {
        harnessGrade: grade,
        harnessConformance: {
          identical: 3,
          divergent: 1,
          absent: 2,
          divergentFiles: [".claude/agents/reviewer.md"],
          absentFiles: [],
        },
      }),
    );

    expect(report).toContain("**Wiring (structural):** 11 of 12 checks pass.");
    expect(report).toContain("**Quality (rubric):** 75% over 4 checks");
    expect(report).toContain(
      "3 identical, 1 divergent, 2 absent. Informational only",
    );
    const wiring = report.split("### Wiring findings")[1] ?? "";
    expect(wiring.split("### Quality findings")[0]).toContain(
      "- [hook-dangling] .claude/hooks/gone.mjs",
    );
    expect(report.split("### Quality findings (advisory)")[1]).toContain(
      "- [hook-timeout] PreToolUse hook",
    );
    expect(report).toContain("- .claude/agents/reviewer.md");
  });

  it("renders the toolchain grade as three separate measurements, with findings split by level", () => {
    const grade: ToolchainGrade = {
      ...CLEAN_TOOLCHAIN_GRADE,
      structural: { checked: 9, failed: 1 },
      rubric: {
        ...CLEAN_TOOLCHAIN_GRADE.rubric,
        tsconfig: { checked: 12, failed: 3 },
      },
      rubricScore: 0.75,
      findings: [
        {
          ruleId: "tsconfig-emit-coherence",
          level: "structural",
          category: "tsconfig",
          subject: "tsconfig.build.json",
          message: "is compiled by the `build` script but sets no outDir",
        },
        {
          ruleId: "strict-flags",
          level: "rubric",
          category: "tsconfig",
          subject: "tsconfig.json",
          message: "noUncheckedIndexedAccess is not set (want true)",
        },
      ],
    };
    const report = renderReport(
      baseInventory(templateRoot, {
        toolchainGrade: grade,
        toolchainConformance: {
          identical: 4,
          divergent: 2,
          absent: 1,
          divergentFiles: ["tsconfig.base.json"],
          absentFiles: ["vitest.config.ts"],
        },
      }),
    );
    const section =
      report
        .split("## Toolchain grade")[1]
        ?.split("## Existing Claude Code")[0] ?? "";

    expect(section).toContain("**Wiring (structural):** 8 of 9 checks pass.");
    expect(section).toContain("**Quality (rubric):** 75% over 12 checks");
    expect(section).toContain(
      "4 identical, 2 divergent, 1 absent. Informational only",
    );
    expect(
      section
        .split("### Toolchain wiring findings")[1]
        ?.split("### Toolchain quality")[0],
    ).toContain("- [tsconfig-emit-coherence] tsconfig.build.json");
    expect(
      section.split("### Toolchain quality findings (advisory)")[1],
    ).toContain(
      "- [strict-flags] tsconfig.json -- noUncheckedIndexedAccess is not set",
    );
  });

  it("says None under both toolchain headings for a clean toolchain grade", () => {
    const report = renderReport(baseInventory(templateRoot));
    const section =
      report
        .split("## Toolchain grade")[1]
        ?.split("## Existing Claude Code")[0] ?? "";
    expect(section).toContain("### Toolchain wiring findings\n\nNone.");
    expect(section).toContain(
      "### Toolchain quality findings (advisory)\n\nNone.",
    );
  });

  it("says there is nothing to grade when no toolchain file was found", () => {
    const empty = { checked: 0, failed: 0 };
    const report = renderReport(
      baseInventory(templateRoot, {
        toolchainGrade: {
          findings: [],
          structural: empty,
          rubric: {
            tsconfig: empty,
            modules: empty,
            eslint: empty,
            testing: empty,
            gates: empty,
            deps: empty,
          },
          rubricScore: 1,
        },
      }),
    );
    expect(report).toContain("nothing to grade.");
    expect(report).not.toContain("### Toolchain wiring findings");
  });

  it("says None under each findings heading for a clean grade", () => {
    const report = renderReport(baseInventory(templateRoot));
    const grade = report
      .split("## Harness grade")[1]
      ?.split("## Human-facing")[0];
    expect(grade).toContain("### Wiring findings\n\nNone.");
    expect(grade).toContain("### Quality findings (advisory)\n\nNone.");
  });

  it("has nothing to grade when there is neither a .claude/ directory nor a CLAUDE.md", () => {
    const survey = baseSurvey({
      harness: {
        present: false,
        settingsFile: undefined,
        agents: [],
        skills: [],
        hooks: [],
        rules: [],
        commands: [],
        hasSettingsLocal: false,
        hasClaudeMd: false,
        claudeMdHeadings: [],
        pluginLayout: null,
      },
    });
    const report = renderReport(baseInventory(templateRoot, { survey }));
    expect(report).toContain("nothing to grade");
  });

  it("reports no docs found when the docs survey is empty", () => {
    const survey = baseSurvey({ docs: { files: [] } });
    const report = renderReport(baseInventory(templateRoot, { survey }));
    expect(report).toContain("No CONTRIBUTING.md");
  });

  it("flags a cap that would be exceeded post-merge", () => {
    const survey = baseSurvey({
      harness: {
        present: true,
        settingsFile: "settings.json",
        agents: Array.from({ length: 6 }, (_, i) => ({
          name: `agent-${i}`,
          model: undefined,
        })),
        skills: [],
        hooks: [],
        rules: [],
        commands: [],
        hasSettingsLocal: false,
        hasClaudeMd: false,
        claudeMdHeadings: [],
        pluginLayout: null,
      },
    });
    const report = renderReport(baseInventory(templateRoot, { survey }));
    expect(report).toContain("⚠ over cap");
  });

  it("lists divergent conflicts in a table with their differing keys", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        conflicts: [
          {
            relPath: "package.json",
            status: "divergent",
            keyDiffs: ["type", "scripts"],
          },
          { relPath: "README.md", status: "absent", keyDiffs: undefined },
          { relPath: "tsconfig.json", status: "identical", keyDiffs: [] },
        ],
      }),
    );
    expect(report).toContain("| package.json | type, scripts |");
    expect(report).toContain("1 file(s) would be added cleanly");
    expect(report).toContain("1 file(s) already match");
    expect(report).toContain("1 file(s) conflict");
  });

  it("reports no conflicts when the conflict list has nothing divergent", () => {
    const report = renderReport(baseInventory(templateRoot, { conflicts: [] }));
    expect(report).toContain("No conflicts found.");
  });

  it("tells the reader where absent files are staged for /customize, counting stagedBaseline.files.length -- not absent.length", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        conflicts: [
          { relPath: "README.md", status: "absent", keyDiffs: undefined },
          {
            relPath: "eslint.config.js",
            status: "absent",
            keyDiffs: undefined,
          },
          {
            relPath: "docs/architecture.md",
            status: "absent",
            keyDiffs: undefined,
          },
          { relPath: "package.json", status: "identical", keyDiffs: [] },
        ],
        // Only 3 of the 3 absent conflicts actually staged (this fixture
        // intentionally keeps the counts equal in SHAPE but distinguishes
        // them by SOURCE: the printed number must read from
        // stagedBaseline.files.length, never conflicts.filter(absent).length
        // -- see the next test for the case where they diverge).
        stagedBaseline: {
          dir: ".groundwork/baseline",
          suffix: ".staged",
          files: [
            stagedFile("README.md"),
            stagedFile("eslint.config.js"),
            stagedFile("docs/architecture.md"),
          ],
        },
      }),
    );
    expect(report).toContain(
      "- 3 file(s) would be added cleanly (no collision); 3 staged for " +
        "/customize at .groundwork/baseline/ (inert copies, each with a " +
        ".staged suffix).",
    );
  });

  it("prints the staged count from files.length, which can legitimately diverge from the absent count (an unmatched template path is a staging failure elsewhere, not reflected here)", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        conflicts: [
          { relPath: "README.md", status: "absent", keyDiffs: undefined },
          {
            relPath: "eslint.config.js",
            status: "absent",
            keyDiffs: undefined,
          },
        ],
        stagedBaseline: {
          dir: ".groundwork/baseline",
          suffix: ".staged",
          files: [stagedFile("README.md")],
        },
      }),
    );
    expect(report).toContain(
      "- 2 file(s) would be added cleanly (no collision); 1 staged for " +
        "/customize at .groundwork/baseline/ (inert copies, each with a " +
        ".staged suffix).",
    );
  });

  it("omits the staged clause entirely when nothing was staged, even though files are absent", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        conflicts: [
          { relPath: "README.md", status: "absent", keyDiffs: undefined },
          {
            relPath: "eslint.config.js",
            status: "absent",
            keyDiffs: undefined,
          },
        ],
        stagedBaseline: {
          dir: ".groundwork/baseline",
          suffix: ".staged",
          files: [],
        },
      }),
    );
    expect(report).toContain(
      "- 2 file(s) would be added cleanly (no collision).",
    );
    expect(report).not.toContain("staged for /customize");
  });

  it("mentions the staged copies are inert in the closing next-steps paragraph", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        stagedBaseline: {
          dir: ".groundwork/baseline",
          suffix: ".staged",
          files: [stagedFile("eslint.config.js")],
        },
      }),
    );
    expect(report).toContain("inert copies");
  });

  it("omits the closing staged-files paragraph entirely when stagedBaseline.files is empty (nothing to decide about)", () => {
    // Default baseInventory's stagedBaseline.files is [] -- nothing was
    // staged, so there is no .staged copy to commit or .gitignore.
    const report = renderReport(baseInventory(templateRoot));
    expect(report).not.toContain("Decide whether to commit or ignore");
    expect(report).not.toContain("may flag them");
  });

  function stagedPackFixture() {
    return {
      name: "harness-extras",
      dir: ".groundwork/packs/harness-extras",
      suffix: ".staged",
      manifest: {
        path: "pack.json",
        staged: "pack.json.staged",
        sha256: "a".repeat(64),
      },
      files: [
        {
          path: ".claude/hooks/guard-readonly-bash.mjs",
          staged: ".claude/hooks/guard-readonly-bash.mjs.staged",
          sha256: "b".repeat(64),
        },
      ],
    };
  }

  it("also mentions .groundwork/packs/ and the .staged suffix (pack.json included) in the closing paragraph when stagedPacks has entries, even though stagedBaseline.files is empty", () => {
    const report = renderReport(
      baseInventory(templateRoot, { stagedPacks: [stagedPackFixture()] }),
    );

    expect(report).toContain(".groundwork/packs/");
    expect(report).toContain(".staged");
    expect(report).toMatch(/pack\.json/);
    // Gated on confirmation, not installed outright.
    expect(report).toMatch(/confirm|only after/);
  });

  it("omits the closing staged-files paragraph entirely when BOTH stagedBaseline.files and stagedPacks are empty", () => {
    const report = renderReport(
      baseInventory(templateRoot, { stagedPacks: [] }),
    );
    expect(report).not.toContain("Decide whether to commit or ignore");
    expect(report).not.toContain("may flag them");
    expect(report).not.toContain(".groundwork/packs/");
  });

  it("never leaves the could-not-determine section empty when undetermined entries exist", () => {
    const survey = baseSurvey({
      undetermined: ["could not parse lefthook.yml"],
    });
    const report = renderReport(baseInventory(templateRoot, { survey }));
    expect(report).toContain("could not parse lefthook.yml");
    expect(report).not.toContain("Nothing -- every file");
  });

  it("says nothing was undetermined when the list is empty", () => {
    const report = renderReport(baseInventory(templateRoot));
    expect(report).toContain(
      "Nothing -- every file the survey looked at parsed cleanly.",
    );
  });

  it("reports no packs found when templates/packs has nothing", () => {
    const report = renderReport(baseInventory(templateRoot));
    expect(report).toContain("## Available packs");
    expect(report).toContain("No packs found under `templates/packs/`.");
    // No packs -- the caps table stays at its original column count.
    expect(report).not.toContain("+ adopt packs");
  });

  it("lists a pack's budget, wiring observations, and adopt notes", () => {
    const report = renderReport(
      baseInventory(templateRoot, { packs: [basePackSurvey()] }),
    );
    expect(report).toContain("### harness-extras");
    expect(report).toContain("Modes: fresh, adopt");
    expect(report).toContain(
      "Budget: 1 agent(s), 0 skill(s), 3 hook(s), 0 workflow(s), 0 script(s)",
    );
    expect(report).toContain("no .claude/settings.json found");
    expect(report).toContain("Adopt notes: some note about a gate dependency");
  });

  it("adds a + adopt packs column to the caps table when any pack is listed", () => {
    const report = renderReport(
      baseInventory(templateRoot, { packs: [basePackSurvey()] }),
    );
    expect(report).toContain("+ adopt packs");
    expect(report).toContain('"+ adopt packs"');
  });

  it("includes both the CLI version and the inventory schema version in the header", () => {
    // schemaVersion 7 is distinct from any digit in cliVersion ("0.1.0") or
    // generatedAt's year, so a match on "7" in the header can only come from
    // schemaVersion being rendered.
    const report = renderReport(
      baseInventory(templateRoot, { schemaVersion: 7 }),
    );
    const header = report.split("\n").slice(0, 5).join("\n");
    expect(header).toContain("0.1.0");
    expect(header).toMatch(/schema[^\n]*7/i);
  });

  it("renders a Workflows row in the caps table, over cap once a pack's declared budget is accounted for", () => {
    // Baseline sits exactly at the workflows cap; the existing project's own
    // survey has none. Without adding the pack's declared budget into the
    // displayed post-merge total, this would show "at cap, not over" -- the
    // exact gap this test proves.
    mkdirSync(join(templateRoot, ".github", "workflows"), {
      recursive: true,
    });
    for (let i = 0; i < CAP_LIMITS.workflows; i++) {
      writeFileSync(
        join(templateRoot, ".github", "workflows", `wf-${i}.yml`),
        "",
      );
    }
    const survey = baseSurvey();
    const surveyWithNoExistingWorkflows = {
      ...survey,
      toolchain: {
        ...survey.toolchain,
        workflows: { files: [], needsReading: true },
      },
    };
    const report = renderReport(
      baseInventory(templateRoot, {
        survey: surveyWithNoExistingWorkflows,
        packs: [
          basePackSurvey({
            budget: {
              agents: 0,
              skills: 0,
              hooks: 0,
              workflows: 1,
              scripts: 0,
            },
          }),
        ],
      }),
    );

    const workflowsRow = report
      .split("\n")
      .find((line) => line.startsWith("| Workflows |"));
    expect(workflowsRow).toBeDefined();
    expect(workflowsRow).toContain("⚠ over cap");
  });

  it("renders a Scripts row in the caps table", () => {
    const report = renderReport(baseInventory(templateRoot));
    const scriptsRow = report
      .split("\n")
      .find((line) => line.startsWith("| Scripts |"));
    expect(scriptsRow).toBeDefined();
  });

  describe("the '## Next step' section's lead sentence", () => {
    it("keeps the generic '/customize' sentence when nextStep is not given", () => {
      const report = renderReport(baseInventory(templateRoot));

      expect(report).toContain(
        "Open this project in Claude Code and run `/customize`. It reads " +
          "this report",
      );
    });

    it.each([
      ["an empty string", ""],
      ["just the 'Next: ' prefix with nothing after it", "Next: "],
      ["whitespace only", "   "],
    ])(
      "falls back to the generic sentence, same as the default, when nextStep is %s",
      (_label, nextStep) => {
        const defaultReport = renderReport(baseInventory(templateRoot));
        const report = renderReport(baseInventory(templateRoot), nextStep);

        expect(report).toBe(defaultReport);
        expect(report).toContain(
          "Open this project in Claude Code and run `/customize`. It reads " +
            "this report",
        );
      },
    );

    it("replaces the lead sentence with nextStep (its 'Next: ' prefix stripped, first letter upper-cased), keeping the rest of the paragraph", () => {
      const nextStep =
        "Next: the current /customize skill is staged at " +
        ".groundwork/customize/, but Claude Code does not load skills from " +
        "there -- run the plugin's own /customize.";

      const report = renderReport(baseInventory(templateRoot), nextStep);

      expect(report).not.toContain(
        "Open this project in Claude Code and run `/customize`.",
      );
      expect(report).toContain(
        "The current /customize skill is staged at .groundwork/customize/, " +
          "but Claude Code does not load skills from there -- run the " +
          "plugin's own /customize. It reads this report",
      );
    });
  });

  it("lists a pack's own divergent file conflicts in a table", () => {
    const report = renderReport(
      baseInventory(templateRoot, {
        packs: [
          basePackSurvey({
            fileConflicts: [
              {
                relPath: "bin/file-budget-baseline.json",
                status: "divergent",
                keyDiffs: undefined,
              },
            ],
          }),
        ],
      }),
    );
    expect(report).toContain(
      "| bin/file-budget-baseline.json | (whole file) |",
    );
  });

  describe("plugin repositories and halves with nothing gradable", () => {
    const EMPTY = { checked: 0, failed: 0 };
    const PLUGIN_LAYOUT = {
      manifest: ".claude-plugin/plugin.json",
      components: ["hooks/hooks.json", "skills/"],
    } as const;

    function harnessOnlySettingsLocal(
      pluginLayout: Inventory["survey"]["harness"]["pluginLayout"],
    ): ProjectSurvey {
      return baseSurvey({
        harness: {
          present: true,
          settingsFile: undefined,
          agents: [],
          skills: [],
          hooks: [],
          rules: [],
          commands: [],
          hasSettingsLocal: true,
          hasClaudeMd: false,
          claudeMdHeadings: [],
          pluginLayout,
        },
      });
    }

    const ZERO_HARNESS_GRADE: HarnessGrade = {
      findings: [],
      structural: EMPTY,
      rubric: {
        settings: EMPTY,
        hooks: EMPTY,
        skills: EMPTY,
        agents: EMPTY,
        rules: EMPTY,
        "claude-md": EMPTY,
      },
      rubricScore: 1,
    };

    function harnessSection(report: string): string {
      return (
        report.split("## Harness grade")[1]?.split("## Human-facing")[0] ?? ""
      );
    }

    function toolchainSection(report: string): string {
      return (
        report
          .split("## Toolchain grade")[1]
          ?.split("## Existing Claude Code")[0] ?? ""
      );
    }

    it("harness grade with zero checks in both halves says so, with no percentage", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          survey: harnessOnlySettingsLocal(null),
          harnessGrade: ZERO_HARNESS_GRADE,
        }),
      );
      const section = harnessSection(report);

      expect(section).toContain(
        "**Wiring (structural):** no checks applied (nothing found, or nothing the grader could read).",
      );
      expect(section).toContain("**Quality (rubric):** no checks applied.");
      expect(section).not.toContain("100%");
      expect(section).not.toContain("0 of 0 checks pass");
      expect(section).not.toContain("over 0 checks");
    });

    it("harness grade: structural 0 with a gradable rubric keeps the rubric text and says no wiring checks applied", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          harnessGrade: {
            ...ZERO_HARNESS_GRADE,
            rubric: {
              ...ZERO_HARNESS_GRADE.rubric,
              hooks: { checked: 4, failed: 1 },
            },
            rubricScore: 0.75,
          },
        }),
      );
      const section = harnessSection(report);

      expect(section).toContain(
        "**Wiring (structural):** no checks applied (nothing found, or nothing the grader could read).",
      );
      expect(section).toContain("**Quality (rubric):** 75% over 4 checks");
      expect(section).not.toContain("0 of 0 checks pass");
    });

    it("harness grade: rubric 0 with gradable wiring keeps the wiring text and says no rubric checks applied", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          harnessGrade: {
            ...ZERO_HARNESS_GRADE,
            structural: { checked: 12, failed: 1 },
          },
        }),
      );
      const section = harnessSection(report);

      expect(section).toContain(
        "**Wiring (structural):** 11 of 12 checks pass.",
      );
      expect(section).toContain("**Quality (rubric):** no checks applied.");
      expect(section).not.toContain("100%");
      expect(section).not.toContain("over 0 checks");
    });

    it("toolchain grade: structural 0 with a gradable rubric says no wiring checks applied and keeps the rubric text", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          toolchainGrade: {
            ...CLEAN_TOOLCHAIN_GRADE,
            structural: EMPTY,
            rubric: {
              ...CLEAN_TOOLCHAIN_GRADE.rubric,
              tsconfig: { checked: 12, failed: 3 },
            },
            rubricScore: 0.75,
          },
        }),
      );
      const section = toolchainSection(report);

      expect(section).toContain(
        "**Wiring (structural):** no checks applied (nothing found, or nothing the grader could read).",
      );
      expect(section).toContain("**Quality (rubric):** 75% over 12 checks");
      expect(section).not.toContain("0 of 0 checks pass");
      expect(section).not.toContain("nothing to grade.");
    });

    it("toolchain grade: rubric 0 with gradable wiring keeps the wiring text and says no rubric checks applied", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          toolchainGrade: {
            ...CLEAN_TOOLCHAIN_GRADE,
            structural: { checked: 9, failed: 1 },
            rubric: {
              tsconfig: EMPTY,
              modules: EMPTY,
              eslint: EMPTY,
              testing: EMPTY,
              gates: EMPTY,
              deps: EMPTY,
            },
            rubricScore: 1,
          },
        }),
      );
      const section = toolchainSection(report);

      expect(section).toContain("**Wiring (structural):** 8 of 9 checks pass.");
      expect(section).toContain("**Quality (rubric):** no checks applied.");
      expect(section).not.toContain("100%");
      expect(section).not.toContain("nothing to grade.");
    });

    it("lists the plugin layout and its components under the existing harness", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          survey: harnessOnlySettingsLocal(PLUGIN_LAYOUT),
        }),
      );
      expect(report).toContain(
        "- Plugin layout: .claude-plugin/plugin.json; components: hooks/hooks.json, skills/",
      );
    });

    it('says "components: none" for a manifest with no components', () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          survey: harnessOnlySettingsLocal({
            manifest: ".claude-plugin/plugin.json",
            components: [],
          }),
        }),
      );
      expect(report).toContain(
        "- Plugin layout: .claude-plugin/plugin.json; components: none",
      );
    });

    describe("when .claude/ and CLAUDE.md are both absent", () => {
      const noHarnessSurvey = (
        pluginLayout: Inventory["survey"]["harness"]["pluginLayout"],
      ): ProjectSurvey =>
        baseSurvey({
          harness: {
            present: false,
            settingsFile: undefined,
            agents: [],
            skills: [],
            hooks: [],
            rules: [],
            commands: [],
            hasSettingsLocal: false,
            hasClaudeMd: false,
            claudeMdHeadings: [],
            pluginLayout,
          },
        });

      it("still lists the plugin layout after the no-harness wording", () => {
        const report = renderReport(
          baseInventory(templateRoot, {
            survey: noHarnessSurvey(PLUGIN_LAYOUT),
          }),
        );
        const section =
          report
            .split("## Existing Claude Code harness")[1]
            ?.split("\n## ")[0] ?? "";
        expect(section).toContain("No `.claude/` directory found");
        expect(section).toContain(
          "- Plugin layout: .claude-plugin/plugin.json; components: hooks/hooks.json, skills/",
        );
        expect(section.indexOf("- Plugin layout")).toBeGreaterThan(
          section.indexOf("No `.claude/` directory found"),
        );
      });

      it("keeps the nothing-to-grade wording and still states the plugin scope line once", () => {
        const scope =
          "Plugin components at the repository root are outside the harness grader's scope (it reads .claude/ and CLAUDE.md).";
        const section = harnessSection(
          renderReport(
            baseInventory(templateRoot, {
              survey: noHarnessSurvey(PLUGIN_LAYOUT),
            }),
          ),
        );
        expect(section).toContain("nothing to grade");
        expect(section.split(scope)).toHaveLength(2);
      });

      it("adds neither plugin line when pluginLayout is null", () => {
        const report = renderReport(
          baseInventory(templateRoot, { survey: noHarnessSurvey(null) }),
        );
        expect(report).not.toContain("Plugin layout");
        expect(report).not.toContain("outside the harness grader's scope");
      });
    });

    it("omits the plugin layout line when pluginLayout is null", () => {
      const report = renderReport(baseInventory(templateRoot));
      expect(report).not.toContain("Plugin layout");
    });

    it("states in the harness grade section that root plugin components are outside the grader's scope, only for a plugin", () => {
      const scope =
        "Plugin components at the repository root are outside the harness grader's scope (it reads .claude/ and CLAUDE.md).";
      const plugin = renderReport(
        baseInventory(templateRoot, {
          survey: harnessOnlySettingsLocal(PLUGIN_LAYOUT),
        }),
      );
      expect(harnessSection(plugin)).toContain(scope);

      const plain = renderReport(baseInventory(templateRoot));
      expect(plain).not.toContain("outside the harness grader's scope");
    });

    it.each([
      ["a plugin manifest is present", PLUGIN_LAYOUT, [], "true"],
      ["no plugin manifest is present", null, [], "false"],
      [
        "no manifest and an unrelated undetermined entry",
        null,
        ["could not parse lefthook.yml"],
        "false",
      ],
      [
        "no manifest and a .claude-plugin probe could not be determined",
        null,
        ["/p/.claude-plugin/plugin.json exists but is not a regular file"],
        "unknown (see Could not be determined)",
      ],
      [
        "a manifest is present even though a .claude-plugin note exists",
        PLUGIN_LAYOUT,
        ["/p/.claude-plugin/other noted"],
        "true",
      ],
    ] as const)(
      "ends the kind evidence line with the claude plugin manifest flag when %s",
      (_label, pluginLayout, undetermined, flag) => {
        const report = renderReport(
          baseInventory(templateRoot, {
            survey: baseSurvey({
              undetermined: [...undetermined],
              harness: {
                ...baseSurvey().harness,
                pluginLayout,
              },
            }),
          }),
        );
        const line = report
          .split("\n")
          .find((l) => l.startsWith("- Kind evidence:"));
        expect(line).toBe(
          `- Kind evidence: exports map=true, bin=false, main=false, framework deps=none, claude plugin manifest=${flag}`,
        );
      },
    );
  });

  describe("the '+ adopt packs' caps column", () => {
    // The fixture's 7 skill dirs plus the /customize skill that
    // countBaselineCaps adds put the Skills baseline AT the cap (8). Drop
    // one dir so the baseline is 7: an adopt pack of +1 lands exactly on the
    // cap, +2 tips it over, and a fresh-only pack's +5 would be over it.
    beforeEach(() => {
      rmSync(join(templateRoot, ".claude", "skills", "harness-guidance"), {
        recursive: true,
      });
    });

    function skillsRow(report: string): string[] {
      const row = report
        .split("\n")
        .find((line) => line.startsWith("| Skills |"));
      expect(row).toBeDefined();
      return (row ?? "")
        .split("|")
        .map((cell) => cell.trim())
        .filter((cell) => cell !== "");
    }

    const noSkillsSurvey = (): ProjectSurvey =>
      baseSurvey({
        // No existing agents/hooks either: the baseline already sits at those
        // caps, so any existing one would flag a row unrelated to Skills.
        harness: {
          ...baseSurvey().harness,
          skills: [],
          agents: [],
          hooks: [],
        },
      });

    const skillsPack = (
      name: string,
      skills: number,
      modes: ("fresh" | "adopt")[],
    ): Inventory["packs"][number] =>
      basePackSurvey({
        name,
        modes,
        budget: { agents: 0, skills, hooks: 0, workflows: 0, scripts: 0 },
      });

    it("labels the column '+ adopt packs' and never '+ all packs'", () => {
      const report = renderReport(
        baseInventory(templateRoot, { packs: [basePackSurvey()] }),
      );
      expect(report).toContain("+ adopt packs");
      expect(report).not.toContain("+ all packs");
    });

    it("words the footnote as fresh-only packs being excluded, and still points at Available packs for every pack's numbers", () => {
      const report = renderReport(
        baseInventory(templateRoot, { packs: [basePackSurvey()] }),
      );
      expect(report).toContain("fresh-only");
      expect(report).toContain("adopt mode cannot install");
      expect(report).toContain("## Available packs");
      expect(report).not.toContain("sums every pack listed below");
    });

    it("excludes a fresh-only pack from the column sum and the post-merge total", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          survey: noSkillsSurvey(),
          packs: [
            skillsPack("adoptable", 1, ["fresh", "adopt"]),
            skillsPack("publishing", 5, ["fresh"]),
          ],
        }),
      );
      // baseline skills (7) + existing (0) + adopt pack (1) = 8, the cap.
      expect(skillsRow(report)).toEqual([
        "Skills",
        "7",
        "0",
        "+1",
        "8",
        String(CAP_LIMITS.skills),
      ]);
    });

    it("does not flag over cap because of a fresh-only pack", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          survey: noSkillsSurvey(),
          packs: [skillsPack("publishing", 5, ["fresh"])],
        }),
      );
      const row = skillsRow(report);
      expect(row).toEqual([
        "Skills",
        "7",
        "0",
        "+0",
        "7",
        String(CAP_LIMITS.skills),
      ]);
      expect(report).not.toContain("over cap");
    });

    it("still flags over cap when the adopt-capable packs alone tip it", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          survey: noSkillsSurvey(),
          packs: [
            skillsPack("adoptable", 2, ["adopt"]),
            skillsPack("publishing", 5, ["fresh"]),
          ],
        }),
      );
      expect(skillsRow(report)).toEqual([
        "Skills",
        "7",
        "0",
        "+2",
        "9 ⚠ over cap",
        String(CAP_LIMITS.skills),
      ]);
    });

    it("keeps listing a fresh-only pack under Available packs", () => {
      const report = renderReport(
        baseInventory(templateRoot, {
          packs: [skillsPack("publishing", 5, ["fresh"])],
        }),
      );
      expect(report.split("\n## Available packs\n")[1]).toContain(
        "### publishing",
      );
    });
  });
});
