// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gradeHarness } from "../../src/harness/grade.js";
import { RULES } from "../../src/harness/rules.js";
import type { HarnessGrade } from "../../src/harness/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const templatesCoreDir = join(
  here,
  "..",
  "..",
  "..",
  "..",
  "templates",
  "core",
);

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-grade-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(rel: string, content: string): void {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function settings(commands: { file: string; timeout?: number }[]): string {
  return JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: "Write",
          hooks: commands.map(({ file, timeout }) => ({
            type: "command",
            command: `node "$CLAUDE_PROJECT_DIR/.claude/hooks/${file}"`,
            ...(timeout === undefined ? {} : { timeout }),
          })),
        },
      ],
    },
  });
}

const GOOD_DESCRIPTION =
  "A description long enough to trigger on reliably, naming when to use it.";

function ids(grade: HarnessGrade, level?: "structural" | "rubric"): string[] {
  return grade.findings
    .filter((finding) => level === undefined || finding.level === level)
    .map((finding) => `${finding.ruleId}:${finding.subject}`)
    .sort();
}

/** Every subject a given rule id reported, sorted. */
function idsFor(grade: HarnessGrade, ruleId: string): string[] {
  return grade.findings
    .filter((finding) => finding.ruleId === ruleId)
    .map((finding) => finding.subject)
    .sort();
}

/** A harness that is clean under every rule. */
function writeCleanHarness(): void {
  write(
    ".claude/settings.json",
    settings([{ file: "guard.mjs", timeout: 30 }]),
  );
  write(
    ".claude/hooks/guard.mjs",
    'import { realpathSync } from "node:fs";\nrealpathSync(process.argv[1]);\n',
  );
  write(
    ".claude/agents/reviewer.md",
    `---\nname: reviewer\ndescription: ${GOOD_DESCRIPTION}\ntools: Read, Grep\nmodel: claude-sonnet-5\n---\nbody\n`,
  );
  write(
    ".claude/skills/starting-work/SKILL.md",
    `---\nname: starting-work\ndescription: >-\n  ${GOOD_DESCRIPTION}\n---\n# starting-work\nSee references/table.md.\n`,
  );
  write(".claude/skills/starting-work/references/table.md", "# table\n");
  write(".claude/rules/src.md", '---\npaths:\n  - "src/**"\n---\nrule body\n');
  write("src/index.ts", "export {};\n");
  write(
    "CLAUDE.md",
    "# Project\n\nSee `.claude/rules/src.md` and `.claude/skills/starting-work/`.\n",
  );
}

describe("gradeHarness -- a clean harness", () => {
  it("has no findings and a perfect rubric score", () => {
    writeCleanHarness();
    const grade = gradeHarness(root);
    expect(ids(grade)).toEqual([]);
    expect(grade.structural.failed).toBe(0);
    expect(grade.rubricScore).toBe(1);
  });

  it("grades an empty directory as clean rather than failing", () => {
    const grade = gradeHarness(root);
    expect(grade.findings).toEqual([]);
    expect(grade.structural.checked).toBe(0);
    expect(grade.rubricScore).toBe(1);
  });
});

describe("gradeHarness -- structural defects", () => {
  it("catches a dangling hook, an orphan hook, an unparseable-frontmatter skill, and a skill/agent naming mismatch", () => {
    writeCleanHarness();
    write(
      ".claude/settings.json",
      settings([
        { file: "guard.mjs", timeout: 30 },
        { file: "gone.mjs", timeout: 30 },
      ]),
    );
    write(".claude/hooks/orphan.mjs", "// never registered\n");
    write(".claude/skills/no-frontmatter/SKILL.md", "# just markdown\n");
    write(".claude/skills/no-skill-md/notes.md", "x\n");
    write(
      ".claude/skills/wrong-name/SKILL.md",
      `---\nname: other\ndescription: ${GOOD_DESCRIPTION}\n---\n`,
    );
    write(
      ".claude/agents/mismatch.md",
      `---\nname: someone-else\ndescription: ${GOOD_DESCRIPTION}\ntools: Read\nmodel: sonnet\n---\n`,
    );

    const grade = gradeHarness(root);
    expect(
      ids(grade, "structural"),
      JSON.stringify(grade.findings, null, 2),
    ).toEqual([
      "agent-shape:.claude/agents/mismatch.md",
      "hook-dangling:.claude/hooks/gone.mjs",
      "hook-orphan:.claude/hooks/orphan.mjs",
      "skill-shape:.claude/skills/no-frontmatter",
      "skill-shape:.claude/skills/no-skill-md",
      "skill-shape:.claude/skills/wrong-name",
    ]);
    expect(grade.structural.failed).toBe(6);
  });

  it("accepts a skill with no `name` (it defaults to the directory) and reports a missing description only as a quality gap", () => {
    writeCleanHarness();
    write(
      ".claude/skills/no-name/SKILL.md",
      `---\ndescription: ${GOOD_DESCRIPTION}\n---\nbody\n`,
    );
    write(".claude/skills/no-desc/SKILL.md", "---\nname: no-desc\n---\nbody\n");
    const grade = gradeHarness(root);
    expect(ids(grade, "structural")).toEqual([]);
    expect(ids(grade, "rubric")).toEqual([
      "description-substance:.claude/skills/no-desc",
    ]);
  });

  // The skill listing cuts `description` + `when_to_use` together at 1,536
  // characters (code.claude.com/docs/en/skills, frontmatter reference).
  it("flags a skill whose description and when_to_use together pass the 1,536-char listing cap, and only that", () => {
    writeCleanHarness();
    const description = "d".repeat(1000);
    write(
      ".claude/skills/long/SKILL.md",
      `---\nname: long\ndescription: ${description}\nwhen_to_use: ${"w".repeat(537)}\n---\nbody\n`,
    );
    write(
      ".claude/skills/edge/SKILL.md",
      `---\nname: edge\ndescription: ${description}\nwhen_to_use: ${"w".repeat(536)}\n---\nbody\n`,
    );
    write(
      ".claude/skills/short/SKILL.md",
      `---\nname: short\ndescription: ${GOOD_DESCRIPTION}\nwhen_to_use: ${"w".repeat(1400)}\n---\nbody\n`,
    );
    const grade = gradeHarness(root);
    expect(idsFor(grade, "description-substance")).toEqual([
      ".claude/skills/long",
    ]);
    expect(
      grade.findings.find((f) => f.subject === ".claude/skills/long")?.message,
    ).toContain("1537 chars");
  });

  it("flags a bare Bash in a skill's allowed-tools, in the string and the list form, and accepts scoped entries", () => {
    writeCleanHarness();
    const skill = (name: string, allowed: string): void =>
      write(
        `.claude/skills/${name}/SKILL.md`,
        `---\nname: ${name}\ndescription: ${GOOD_DESCRIPTION}\nallowed-tools: ${allowed}\n---\nbody\n`,
      );
    skill("wide-string", "Read Bash Grep");
    skill("wide-star", "Bash(*), Read");
    skill("scoped", "Bash(git add *) Bash(git commit *) Read");
    skill("scoped-comma", "Bash(git status *), Bash(git diff *)");
    write(
      ".claude/skills/wide-list/SKILL.md",
      `---\nname: wide-list\ndescription: ${GOOD_DESCRIPTION}\nallowed-tools:\n  - Read\n  - Bash\n---\nbody\n`,
    );
    write(
      ".claude/skills/none/SKILL.md",
      `---\nname: none\ndescription: ${GOOD_DESCRIPTION}\n---\nbody\n`,
    );
    expect(idsFor(gradeHarness(root), "skill-allowed-tools-scope")).toEqual([
      ".claude/skills/wide-list",
      ".claude/skills/wide-star",
      ".claude/skills/wide-string",
    ]);
  });

  it("reports an unparseable settings.json once, without cascading into hook findings", () => {
    writeCleanHarness();
    write(".claude/settings.json", "{ not json");
    const grade = gradeHarness(root);
    expect(ids(grade, "structural")).toEqual([
      "settings-parses:.claude/settings.json",
    ]);
  });

  it("flags a hook that compares process.argv[1] to import.meta.url without realpathSync", () => {
    writeCleanHarness();
    write(
      ".claude/hooks/guard.mjs",
      "if (process.argv[1] === fileURLToPath(import.meta.url)) main();\n",
    );
    expect(ids(gradeHarness(root), "structural")).toEqual([
      "hook-entrypoint:.claude/hooks/guard.mjs",
    ]);
  });

  // [H2] `realpathSync(process.argv[1]) === new URL(import.meta.url).pathname`
  // LOOKS like it does the right thing (it calls realpathSync), but a plain
  // OS filesystem path never equals a URL-encoded pathname component (e.g. a
  // space becomes `%20`), so this comparison is always false -- the hook
  // fails open exactly like the two forms already caught above. The rule
  // recognizes this shape via URL_PATHNAME_ENTRY_POINT alongside
  // BARE_ENTRY_POINT and the literal absence of
  // `realpathSync(process.argv[1])`, so a hook containing that substring
  // still gets flagged rather than slipping through with zero findings.
  it("[H2] flags a hook that calls realpathSync but compares it to a URL .pathname, which never matches", () => {
    writeCleanHarness();
    write(
      ".claude/hooks/guard.mjs",
      "if (realpathSync(process.argv[1]) === new URL(import.meta.url).pathname) main();\n",
    );
    expect(idsFor(gradeHarness(root), "hook-entrypoint")).toEqual([
      ".claude/hooks/guard.mjs",
    ]);
  });

  it("accepts a rule with no frontmatter (unconditional) but flags an empty `paths`", () => {
    writeCleanHarness();
    write(".claude/rules/always.md", "no frontmatter at all\n");
    write(".claude/rules/empty.md", "---\npaths:\n---\nbody\n");
    write(
      "CLAUDE.md",
      "`.claude/rules/src.md` `.claude/rules/always.md` `.claude/rules/empty.md` `.claude/skills/starting-work/`\n",
    );
    expect(ids(gradeHarness(root), "structural")).toEqual([
      "rule-shape:.claude/rules/empty.md",
    ]);
  });

  it("flags a CLAUDE.md path that does not exist, but ignores globs, settings.local.json and a rule it never names", () => {
    writeCleanHarness();
    write(".claude/rules/unlisted.md", '---\npaths:\n  - "src/**"\n---\n');
    write(
      "CLAUDE.md",
      "`.claude/rules/src.md` `.claude/skills/starting-work/` `.claude/skills/deleted/` `.claude/agents/**` `.claude/settings.local.json`.\n",
    );
    expect(ids(gradeHarness(root), "structural")).toEqual([
      "claudemd-refs:CLAUDE.md",
    ]);
  });

  describe("claudemd-refs reads .claude/CLAUDE.md as well as a root CLAUDE.md", () => {
    function refFindings(): { subject: string; message: string }[] {
      return gradeHarness(root)
        .findings.filter((f) => f.ruleId === "claudemd-refs")
        .map(({ subject, message }) => ({ subject, message }))
        .sort((a, b) => a.subject.localeCompare(b.subject));
    }
    const RULE = '---\npaths:\n  - "src/**"\n---\n';

    it("root CLAUDE.md naming no rule: rule files on disk are not a finding and the whole grade has no structural finding", () => {
      writeCleanHarness();
      write(".claude/rules/x.md", RULE);
      write(".claude/rules/y.md", RULE);
      write("CLAUDE.md", "`.claude/skills/starting-work/`\n");
      expect(refFindings()).toEqual([]);
      expect(ids(gradeHarness(root), "structural")).toEqual([]);
    });

    it(".claude/CLAUDE.md only, naming no rule: rule files on disk are not a finding and the whole grade has no structural finding", () => {
      writeCleanHarness();
      rmSync(join(root, "CLAUDE.md"));
      write(".claude/rules/x.md", RULE);
      write(".claude/CLAUDE.md", "`.claude/skills/starting-work/`\n");
      expect(refFindings()).toEqual([]);
      expect(ids(gradeHarness(root), "structural")).toEqual([]);
    });

    it(".claude/CLAUDE.md only: a missing .claude path it names fails under its own subject", () => {
      writeCleanHarness();
      rmSync(join(root, "CLAUDE.md"));
      write(
        ".claude/CLAUDE.md",
        "`.claude/rules/src.md` `.claude/skills/starting-work/` `.claude/skills/deleted/`\n",
      );
      expect(refFindings()).toEqual([
        {
          subject: ".claude/CLAUDE.md",
          message: "names .claude/skills/deleted, which does not exist",
        },
      ]);
    });

    it(".claude/CLAUDE.md only: a missing rule path fails under its own subject", () => {
      writeCleanHarness();
      rmSync(join(root, "CLAUDE.md"));
      write(".claude/CLAUDE.md", "`.claude/rules/gone.md`\n");
      expect(refFindings()).toEqual([
        {
          subject: ".claude/CLAUDE.md",
          message: "names .claude/rules/gone.md, which does not exist",
        },
      ]);
    });

    it("both present: a broken path is reported under the subject of the file that names it", () => {
      writeCleanHarness();
      write(
        "CLAUDE.md",
        "`.claude/rules/src.md` `.claude/skills/starting-work/` `.claude/agents/root-gone.md`\n",
      );
      write(".claude/CLAUDE.md", "`.claude/agents/inner-gone.md`\n");
      expect(refFindings()).toEqual([
        {
          subject: ".claude/CLAUDE.md",
          message: "names .claude/agents/inner-gone.md, which does not exist",
        },
        {
          subject: "CLAUDE.md",
          message: "names .claude/agents/root-gone.md, which does not exist",
        },
      ]);
    });

    it("neither present: no finding even with rule files on disk", () => {
      write(".claude/rules/x.md", RULE);
      expect(refFindings()).toEqual([]);
    });

    it("checked: each named path adds exactly one check", () => {
      write(".claude/rules/x.md", RULE);
      write("CLAUDE.md", "# no refs\n");
      const none = gradeHarness(root);
      write("CLAUDE.md", "`.claude/rules/x.md`\n");
      const one = gradeHarness(root);
      expect(one.structural.checked - none.structural.checked).toBe(1);
    });

    it("checked: adding a rule file adds nothing from this rule", () => {
      // rule-shape counts rule files too, so the same addition is measured
      // without and with a CLAUDE.md; any difference comes from claudemd-refs.
      write(".claude/rules/x.md", RULE);
      const bare = gradeHarness(root).structural.checked;
      write(".claude/rules/z.md", RULE);
      const addedWithout = gradeHarness(root).structural.checked - bare;

      rmSync(join(root, ".claude/rules/z.md"));
      write("CLAUDE.md", "`.claude/rules/x.md`\n");
      const withDoc = gradeHarness(root).structural.checked;
      write(".claude/rules/z.md", RULE);
      const addedWith = gradeHarness(root).structural.checked - withDoc;
      expect(addedWith).toBe(addedWithout);
    });
  });

  it("counts a script wired through a top-level command key like statusLine as registered", () => {
    writeCleanHarness();
    write(".claude/hooks/statusline.mjs", "// status line\n");
    write(
      ".claude/settings.json",
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              hooks: [
                {
                  type: "command",
                  command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/guard.mjs"',
                  timeout: 30,
                },
              ],
            },
          ],
        },
        statusLine: {
          type: "command",
          command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/statusline.mjs"',
        },
      }),
    );
    expect(ids(gradeHarness(root), "structural")).toEqual([]);
  });

  it("flags a script a top-level command key like statusLine names but that is missing", () => {
    writeCleanHarness();
    write(
      ".claude/settings.json",
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              hooks: [
                {
                  type: "command",
                  command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/guard.mjs"',
                  timeout: 30,
                },
              ],
            },
          ],
        },
        statusLine: {
          type: "command",
          command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/missing-sub.mjs"',
        },
      }),
    );
    expect(ids(gradeHarness(root), "structural")).toEqual([
      "hook-dangling:.claude/hooks/missing-sub.mjs",
    ]);
  });

  it("treats a helper module a registered hook imports -- directly or transitively -- as wired, but not an unimported one", () => {
    writeCleanHarness();
    write(
      ".claude/hooks/guard.mjs",
      'import { realpathSync } from "node:fs";\nimport "./layout.mjs";\nrealpathSync(process.argv[1]);\n',
    );
    write(".claude/hooks/layout.mjs", 'import "./glyphs.mjs";\n');
    write(".claude/hooks/glyphs.mjs", "export const G = 1;\n");
    write(".claude/hooks/unused-helper.mjs", "export const U = 1;\n");
    expect(ids(gradeHarness(root), "structural")).toEqual([
      "hook-orphan:.claude/hooks/unused-helper.mjs",
    ]);
  });

  it("counts a hook registered only in settings.local.json as referenced", () => {
    writeCleanHarness();
    write(".claude/hooks/local-only.mjs", "// registered locally\n");
    write(
      ".claude/settings.local.json",
      settings([{ file: "local-only.mjs", timeout: 5 }]),
    );
    expect(ids(gradeHarness(root), "structural")).toEqual([]);
  });
});

// [H3] `.claude/settings.local.json` gets no parse-failure signal at all:
// `loadSnapshot` collapses "does not exist" and "exists but fails to parse"
// into the same `settingsLocal: undefined`, unlike `.claude/settings.json`
// (whose `settings.error` distinguishes the two and gates `hook-dangling` /
// `hook-orphan` via `checked: 0`). A malformed settings.local.json should
// report a `settings-local-parses` finding and make hook-dangling/hook-orphan
// skip judgment (checked: 0) the same way a broken settings.json already does.
describe("gradeHarness -- a malformed settings.local.json (settings-local-parses)", () => {
  it("[H3] reports a settings-local-parses finding when settings.local.json fails to parse", () => {
    writeCleanHarness();
    write(".claude/settings.local.json", "{not valid json");
    const grade = gradeHarness(root);
    expect(idsFor(grade, "settings-local-parses")).toEqual([
      ".claude/settings.local.json",
    ]);
  });

  it("reports nothing for settings-local-parses when settings.local.json is simply absent", () => {
    writeCleanHarness();
    const grade = gradeHarness(root);
    expect(idsFor(grade, "settings-local-parses")).toEqual([]);
  });

  it("[H3] skips hook-orphan judgment rather than misreporting a hook registered only in a broken settings.local.json", () => {
    writeCleanHarness();
    // Registered ONLY here -- settings.json (the clean harness's) never
    // mentions it -- and the hook file genuinely exists on disk.
    write(
      ".claude/hooks/local-registered.mjs",
      "// registered only in settings.local.json\n",
    );
    write(".claude/settings.local.json", "{not valid json");
    const grade = gradeHarness(root);
    // Today: settingsLocal silently becomes `undefined` (identical to "no
    // registrations there"), so hook-orphan still runs off settings.json
    // alone and wrongly reports this hook as unreferenced. The fixed
    // behaviour skips hook-orphan (and hook-dangling) entirely while
    // settings.local.json cannot be trusted, rather than misreporting.
    expect(grade.findings.filter((f) => f.ruleId === "hook-orphan")).toEqual(
      [],
    );
  });
});

describe("gradeHarness -- rubric findings warn, never block", () => {
  it("scores thin descriptions, unpinned/stale models, missing tools, missing timeouts, dead rule globs, oversized skills and dead references", () => {
    writeCleanHarness();
    write(".claude/settings.json", settings([{ file: "guard.mjs" }]));
    write(
      ".claude/agents/reviewer.md",
      "---\nname: reviewer\ndescription: too short\n---\nbody\n",
    );
    write(
      ".claude/agents/stale.md",
      `---\nname: stale\ndescription: ${GOOD_DESCRIPTION}\ntools: Read\nmodel: claude-3-opus\n---\n`,
    );
    write(
      ".claude/skills/starting-work/SKILL.md",
      `---\nname: starting-work\ndescription: ${GOOD_DESCRIPTION}\n---\nSee references/missing.md.\n${"line\n".repeat(600)}`,
    );
    write(".claude/rules/src.md", '---\npaths:\n  - "nowhere/**"\n---\nbody\n');

    const grade = gradeHarness(root);
    expect(grade.structural.failed).toBe(0);
    expect(
      ids(grade, "rubric"),
      JSON.stringify(grade.findings, null, 2),
    ).toEqual([
      "agent-tool-scope:.claude/agents/reviewer.md",
      "description-substance:.claude/agents/reviewer.md",
      "hook-timeout:PreToolUse hook",
      "model-pin-currency:.claude/agents/reviewer.md",
      "model-pin-currency:.claude/agents/stale.md",
      "rule-globs-live:.claude/rules/src.md",
      "skill-body-size:.claude/skills/starting-work",
      "skill-references-resolve:.claude/skills/starting-work",
    ]);
    expect(grade.rubricScore).toBeLessThan(1);
    expect(grade.rubricScore).toBeGreaterThan(0);
  });

  it("matches `**/` globs at the project root and brace alternatives", () => {
    writeCleanHarness();
    write("tests/a.test.ts", "");
    write(
      ".claude/rules/src.md",
      '---\npaths:\n  - "**/tests/**"\n  - "src/**/*.{ts,tsx}"\n---\n',
    );
    expect(ids(gradeHarness(root))).toEqual([]);
  });
});

describe("the real templates/core tree", () => {
  it("grades with zero structural findings", () => {
    const grade = gradeHarness(templatesCoreDir);
    const structural = grade.findings.filter((f) => f.level === "structural");
    expect(
      structural,
      `structural findings: ${JSON.stringify(structural, null, 2)}`,
    ).toEqual([]);
    expect(grade.structural.checked).toBeGreaterThan(20);
  });

  it("carries every rule once, structural rules first", () => {
    const rules = RULES.map((rule) => rule.id);
    expect(new Set(rules).size).toBe(rules.length);
    const firstRubric = RULES.findIndex((rule) => rule.level === "rubric");
    expect(
      RULES.slice(firstRubric).every((rule) => rule.level === "rubric"),
    ).toBe(true);
  });
});

describe("a plugin shipped under .claude/skills/", () => {
  const PLUGIN_JSON = JSON.stringify({
    name: "subagent-rows",
    version: "1.0.0",
    description: "Renders subagent rows.",
    author: { name: "m3l" },
  });

  it("is not graded as a skill: no 'has no SKILL.md' failure for a directory holding .claude-plugin/plugin.json", () => {
    writeCleanHarness();
    write(
      ".claude/skills/subagent-rows/.claude-plugin/plugin.json",
      PLUGIN_JSON,
    );
    write(
      ".claude/skills/subagent-rows/hooks/hooks.json",
      JSON.stringify({ description: "d", modules: ["./register.mjs"] }),
    );
    write(
      ".claude/skills/subagent-rows/hooks/register.mjs",
      "export function register() {}\n",
    );
    const grade = gradeHarness(root);
    expect(
      grade.findings.filter((f) => f.subject.includes("subagent-rows")),
    ).toEqual([]);
    expect(ids(grade, "structural")).toEqual([]);
  });

  it("still flags a sibling skill directory that has neither SKILL.md nor a plugin manifest", () => {
    writeCleanHarness();
    write(
      ".claude/skills/subagent-rows/.claude-plugin/plugin.json",
      PLUGIN_JSON,
    );
    write(".claude/skills/not-a-plugin/notes.md", "x\n");
    expect(ids(gradeHarness(root), "structural")).toEqual([
      "skill-shape:.claude/skills/not-a-plugin",
    ]);
  });
});
