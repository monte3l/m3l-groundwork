// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Guards the load-bearing clauses of the `/customize update` entry: the
 * merged sub-command router in `SKILL.md`, the procedure in `update.md` that
 * applies the staged `.groundwork/update/` tree the CLI's `--update` wrote,
 * the "Update an installed pack" section of `pack-install.md`, and the
 * release-please version-marker plumbing. Matching is done against
 * whitespace-collapsed copies so a phrase doesn't break on the markdown's own
 * line wrapping. A missing file reads as "" so only the assertions that need
 * its text fail. Byte identity with `.claude/skills/customize/` is covered by
 * `customize-skill-sync.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const skillDir = join(here, "..", "skills", "customize");

function read(name: string): string {
  const path = join(skillDir, name);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
function flatten(source: string): string {
  return source.replace(/\s+/g, " ");
}

const skillRaw = read("SKILL.md");
const updateRaw = read("update.md");
const update = flatten(updateRaw);
const packInstall = flatten(read("pack-install.md"));

describe("SKILL.md -- the merged sub-command router", () => {
  const frontmatter = skillRaw.slice(0, skillRaw.indexOf("\n---", 4));
  const heading = "## Sub-commands (add-pack, update)";
  const start = skillRaw.indexOf(heading);
  const step0 = skillRaw.indexOf("## Step 0");
  const section = flatten(skillRaw.slice(start, step0));

  it('declares argument-hint: "[add-pack <name> ... | update]"', () => {
    expect(frontmatter).toContain(
      'argument-hint: "[add-pack <name> ... | update]"',
    );
  });

  it("has the Sub-commands section before Step 0", () => {
    expect(start).toBeGreaterThan(-1);
    expect(step0).toBeGreaterThan(start);
  });

  it("routes update to update.md in full and add-pack to add-pack.md", () => {
    expect(section).toMatch(/\$ARGUMENTS[^.]*starts with[^.]*update/);
    expect(section).toMatch(/read \[`update\.md`\]\(update\.md\) in full/i);
    expect(section).toMatch(/read \[`add-pack\.md`\]\(add-pack\.md\) in full/i);
  });

  it("stays at most 18000 bytes", () => {
    expect(Buffer.byteLength(skillRaw, "utf8")).toBeLessThanOrEqual(18000);
  });
});

describe("update.md -- plan gates", () => {
  it("exists and is headed as the update procedure", () => {
    expect(updateRaw).not.toBe("");
    expect(update).toMatch(/\/customize update/);
  });

  it("understands schemaVersion 1 and stops on a higher one, telling the user to update the plugin", () => {
    expect(update).toMatch(/schemaVersion/);
    expect(update).toMatch(/schemaVersion[^.]*\b1\b/);
    expect(update).toMatch(/higher[^.]*stop[^.]*update[^.]*plugin/i);
  });

  it("checks plan.kind is m3l-groundwork/update-plan", () => {
    expect(update).toContain("m3l-groundwork/update-plan");
    expect(update).toMatch(/kind/);
  });

  it("carries a Skill version marker line for release-please", () => {
    expect(updateRaw).toMatch(
      /^Skill version: \d+\.\d+\.\d+ <!-- x-release-please-version -->$/m,
    );
  });

  it("refuses when the skill's own version is older than plan.cliVersion", () => {
    expect(update).toMatch(/Skill version/);
    expect(update).toContain("cliVersion");
    expect(update).toMatch(/older than[^.]*cliVersion|cliVersion[^.]*newer/i);
    expect(update).toMatch(/refuse|stop/i);
  });
});

describe("update.md -- verification", () => {
  it("hashes every plan.staged file with shasum or node SHA-256", () => {
    expect(update).toMatch(/staged/);
    expect(update).toMatch(/shasum/);
    expect(update).toMatch(/SHA-256/i);
    expect(update).toMatch(/node/i);
  });

  it("stops when no shell is available", () => {
    expect(update).toMatch(/no shell[^.]*stop|stop[^.]*no shell/i);
  });

  it("forbids claiming any check passed when the no-shell stop fires", () => {
    const start = update.search(/no shell/i);
    expect(start).toBeGreaterThanOrEqual(0);
    const paragraph = update.slice(start, start + 900);
    // The stop must forbid stating OR implying that a staged hash, the lock's
    // hash or the working tree's cleanliness was checked or matches.
    expect(paragraph).toMatch(/not (state|claim) or imply/i);
    expect(paragraph).toMatch(/staged file/i);
    expect(paragraph).toMatch(/lock'?s? hash|lock's sha|lock hash/i);
    expect(paragraph).toMatch(/working tree/i);
    expect(paragraph).toMatch(/checked or match/i);
    // Only relaying plan.json is allowed, labelled as the plan's own statement.
    expect(paragraph).toMatch(
      /plan\.json[^.]*(plan's own statement|plan's own claim)|(plan's own statement|plan's own claim)[^.]*plan\.json/i,
    );
  });

  it("forbids describing any file's hashes as matching when the no-shell stop fires", () => {
    const start = update.search(/no shell/i);
    expect(start).toBeGreaterThanOrEqual(0);
    const paragraph = update.slice(start, start + 900).replace(/\s+/g, " ");
    // No file's hashes (customize/ payload, staged files) may be called
    // matching or equal; the skill copy may only relay plan's skill.status.
    expect(paragraph).toMatch(/hashes/i);
    expect(paragraph).toContain("skill.status");
  });

  it("tells the user to re-run /customize update where a shell exists, and that --update only re-stages", () => {
    const start = update.search(/no shell/i);
    expect(start).toBeGreaterThanOrEqual(0);
    const paragraph = update.slice(start, start + 900).replace(/\s+/g, " ");
    expect(paragraph).toContain("/customize update");
    expect(paragraph).toMatch(/re-stages/i);
    expect(paragraph).toMatch(/applies nothing/i);
  });

  it("stops on an extra *.staged file not listed in the plan", () => {
    expect(update).toMatch(
      /extra[^.]*\.staged[^.]*stop|stop[^.]*extra[^.]*\.staged/i,
    );
  });

  it("checks plan.targetDir is the current project", () => {
    expect(update).toContain("targetDir");
    expect(update).toMatch(/targetDir[^.]*(current project|this project)/i);
  });

  it("checks the lock's sha equals plan.base.lockSha256", () => {
    expect(update).toContain("lockSha256");
  });

  it("re-hashes each target and promotes a changed one to review", () => {
    expect(update).toMatch(/re-hash/i);
    expect(update).toMatch(/promot[^.]*review/i);
  });
});

describe("update.md -- presenting and safety", () => {
  it("shows the plan verbatim", () => {
    expect(update).toMatch(/verbatim/i);
  });

  it("requires a git worktree", () => {
    expect(update).toMatch(
      /git worktree|inside a git (work )?tree|git repository/i,
    );
  });

  it("requires `git status --porcelain -z --` over the touched paths to be empty, listing them and stopping otherwise", () => {
    expect(update).toContain("git status --porcelain -z --");
    expect(update).toMatch(/touched/i);
    expect(update).toMatch(/list them[^.]*stop|stop[^.]*list/i);
  });

  it("tolerates unrelated dirty files", () => {
    expect(update).toMatch(
      /unrelated[^.]*(dirty|uncommitted|modified)?[^.]*(fine|ignore|allowed|do not block|don't block)/i,
    );
  });
});

describe("update.md -- decisions", () => {
  it("asks one bulk-defaults question, then one per conflict, review and rename", () => {
    expect(update).toMatch(/bulk/i);
    expect(update).toMatch(/defaults/i);
    expect(update).toMatch(/conflict/i);
    expect(update).toMatch(/review/i);
    expect(update).toMatch(/rename/i);
  });

  it.each(["keep yours", "take groundwork's", "resolve with me", "skip"])(
    "offers the option %s",
    (option) => {
      expect(update.toLowerCase()).toContain(option);
    },
  );

  it("treats a dismissed question as skip", () => {
    expect(update).toMatch(/dismiss[^.]*skip/i);
  });

  it("never writes a file that still contains conflict markers", () => {
    expect(update).toContain("<<<<<<<");
    expect(update).toMatch(/never write[^.]*conflict marker/i);
  });
});

// A project that takes the package.json `prepare` line without bin/install-hooks.mjs
// fails its next fresh install (M3L-442), so step 6 must treat the two as one set.
describe("update.md -- the install-hooks set (M3L-442)", () => {
  const step6 = update.slice(
    update.indexOf("6. **Confirm"),
    update.indexOf("7. **Branch"),
  );
  const phrase =
    "Treat `bin/install-hooks.mjs` and the `package.json` entry as one set too";
  const start = step6.indexOf(phrase);
  const repairStart = step6.indexOf("Whatever the plan lists", start);
  const end = step6.indexOf("Ask per pack too", start);
  const paragraph =
    start === -1 || repairStart === -1 ? "" : step6.slice(start, repairStart);
  const repair =
    repairStart === -1 || end === -1 ? "" : step6.slice(repairStart, end);

  it("is a paragraph of step 6 that asks once for the set", () => {
    expect(start).toBeGreaterThan(-1);
    expect(repairStart).toBeGreaterThan(start);
    expect(end).toBeGreaterThan(repairStart);
    expect(paragraph).toMatch(/otherwise ask once for the set/i);
  });

  it("applies only when the package.json to write runs the script and the project lacks the file", () => {
    expect(paragraph).toMatch(
      /`package\.json` to write has `node bin\/install-hooks\.mjs` as its `prepare` script and the project does not have that file/i,
    );
  });

  it("takes both on the bulk apply-the-defaults answer", () => {
    expect(paragraph).toMatch(/apply the defaults" answer takes both/i);
  });

  it("gives the reason: verify and a fresh install fail, a checkout install can say Already up to date", () => {
    expect(paragraph).toMatch(
      /`pnpm verify` and every fresh `pnpm install`[^.]*fail with `Cannot find module`/i,
    );
    expect(paragraph).toMatch(
      /install in this checkout can still say "Already up to date"/i,
    );
  });

  it("offers both, neither, or package.json with the project's own prepare line", () => {
    expect(paragraph).toMatch(/take both/i);
    expect(paragraph).toMatch(/leave both/i);
    expect(paragraph).toMatch(
      /take `package\.json` with the project's own `prepare` line/i,
    );
  });

  it("makes the own-prepare option a resolve with me checked against the bytes written", () => {
    expect(paragraph).toMatch(
      /resolve with me[^.]*step 8 checks the file against the bytes you wrote, not against a staged hash/i,
    );
  });

  it("never writes the new prepare line while the file is missing", () => {
    expect(paragraph).toMatch(
      /never write the new `prepare` line while the file is missing/i,
    );
  });

  it("passes no --kept for a declined file, so a later update offers it again", () => {
    expect(paragraph).toMatch(
      /declined file[^.]*no `--kept`[^.]*step 10[^.]*later update offers it again/i,
    );
  });

  it("offers only the last two options when the plan lists the file as skip", () => {
    expect(paragraph).toMatch(
      /plan lists the file as `skip`[^.]*nothing is staged[^.]*offer only the last two options/i,
    );
  });

  it("offers the repair in its own paragraph, independent of the first condition", () => {
    expect(repair).toMatch(
      /^Whatever the plan lists, when the project's `prepare` already runs `node bin\/install-hooks\.mjs` and the file is absent, say so and offer the repair: take the file when the plan stages it, or set `prepare` back to `lefthook install`\.\s*$/i,
    );
    expect(repair).not.toContain("to write");
    expect(paragraph).not.toContain("Whatever the plan lists");
  });
});

describe("update.md -- applying", () => {
  it("creates groundwork/update-<base>-to-<cli> with git switch -c before applying", () => {
    expect(update).toContain("groundwork/update-<base>-to-<cli>");
    expect(update).toContain("git switch -c");
    expect(update).toMatch(/before[^.]*apply|apply[^.]*after/i);
  });

  it("words the rename option as kept yours consistently, never kept theirs", () => {
    expect(update).not.toMatch(/unless the user kept theirs/i);
    expect(update).toMatch(/rename[^.]*unless the user kept yours/i);
  });

  it("applies packs through pack-install.md", () => {
    expect(update).toContain("pack-install.md");
  });

  it("removes dropped wiring only when the plan marks it removable and the user confirmed", () => {
    expect(update).toMatch(/dropped wiring|removed wiring|removals?/i);
    expect(update).toContain("plan.packs[].wiring.removed[].removable");
    expect(update).toContain("changed[].applies");
    expect(update).toMatch(/\breason\b/);
    expect(update).not.toMatch(/old fragment/i);
    expect(update).toMatch(/confirm/i);
  });

  it("shows the removable and applies flags with their reason in step 4", () => {
    const step4 = update.slice(
      update.indexOf("4. **Show the plan"),
      update.indexOf("5. **Check it is safe"),
    );
    expect(step4).toContain("removable");
    expect(step4).toContain("applies");
    expect(step4).toContain("reason");
  });

  it("lists the customize payload files and renamedTo targets as touched paths in step 5", () => {
    const step5 = update.slice(
      update.indexOf("5. **Check it is safe"),
      update.indexOf("6. **Confirm"),
    );
    expect(step5).toContain(".claude/skills/customize/");
    expect(step5).toMatch(/payload/i);
    expect(step5).toContain("renamedTo");
  });

  it("stages the full touched set in step 11, not a subset", () => {
    const step11 = update.slice(update.indexOf("11. **Report"));
    expect(step11).toContain("git add -- <touched>");
    expect(step11).toMatch(/payload/i);
    expect(step11).toMatch(/renamedTo|both ends of a rename/i);
  });

  it("re-hash also requires a rename's renamedTo to be absent, else review", () => {
    const step3 = update.slice(
      update.indexOf("3. **Verify before"),
      update.indexOf("4. **Show the plan"),
    );
    expect(step3).toMatch(/renamedTo[^.]*absent/i);
    expect(step3).toMatch(/renamedTo[^.]*review|review[^.]*renamedTo/i);
  });

  it("refreshes .claude/skills/customize/ LAST, touching payload names only", () => {
    expect(update).toContain(".claude/skills/customize/");
    expect(update).toMatch(/last/i);
    expect(update).toMatch(/payload names/i);
  });

  it("offers setupSteps", () => {
    expect(update).toContain("setupSteps");
  });

  it("runs the project gate and reports its result honestly", () => {
    expect(update).toMatch(/gate/i);
    expect(update).toMatch(/honest/i);
  });
});

describe("update.md -- recording", () => {
  const step10 = update.slice(
    update.indexOf("10. **Record"),
    update.indexOf("11. **Report"),
  );

  it("runs the CLI's --record-update at the plan's cliVersion from the project root", () => {
    expect(step10).toContain(
      "npx @monte3l/groundwork@<plan.cliVersion> . --record-update",
    );
  });

  it("passes --kept <path> per keep-yours entry, using a rename's path, not its renamedTo", () => {
    expect(step10).toMatch(
      /`--kept <path>` once per entry the user chose keep yours on \(for a rename, its `path`, not its `renamedTo`\)/,
    );
  });

  it("passes --skipped <path> per skipped entry whose file changed since staging", () => {
    expect(step10).toMatch(
      /`--skipped <path>` once per entry the user skipped whose file step 3 found changed since staging/,
    );
  });

  it("never writes the lock, the ledger or .groundwork/base/ by hand, nor deletes .groundwork/update/", () => {
    expect(step10).toMatch(
      /Never write the lock, the ledger or `\.groundwork\/base\/` by hand, and never delete `\.groundwork\/update\/` yourself/,
    );
  });

  it("shows a refusal verbatim and stops", () => {
    expect(step10).toMatch(
      /refuses \(exit 2\), show its message verbatim and stop/,
    );
  });

  it('records ledger entries with via: "update"', () => {
    expect(step10).toContain('via: "update"');
  });

  it("offers but never makes a commit chore(groundwork): update baseline <a> -> <b>", () => {
    expect(update).toContain("chore(groundwork): update baseline <a> -> <b>");
    expect(update).toMatch(/offer/i);
    expect(update).toMatch(
      /never (make|run|create)[^.]*commit|does not commit|do not commit/i,
    );
  });

  it("stages with git add -- <touched> only", () => {
    expect(update).toContain("git add -- <touched>");
  });

  it("never pushes", () => {
    expect(update).toMatch(/never push/i);
  });

  it("never writes adoption-decisions.json or customization-report.md, and runs no interview", () => {
    expect(update).toMatch(/never write[^.]*adoption-decisions\.json/i);
    expect(update).toContain("customization-report.md");
    expect(update).toMatch(
      /no interview|never run the interview|skip[^.]*interview/i,
    );
  });
});

describe("pack-install.md -- Update an installed pack", () => {
  const start = packInstall.indexOf("Update an installed pack");

  it("has the section", () => {
    expect(start).toBeGreaterThan(-1);
  });

  const section = start === -1 ? "" : packInstall.slice(start);

  it('says the ledger entry gets via: "update"', () => {
    expect(section).toContain('via: "update"');
  });

  it("removes dropped wiring only when the plan marks the item removable, using the plan's fields instead of an old-fragment comparison", () => {
    expect(section).toContain("removable");
    expect(section).toContain("applies");
    expect(section).not.toMatch(/old fragment/i);
  });
});

describe("release-please version-marker plumbing", () => {
  const config = JSON.parse(
    readFileSync(join(repoRoot, "release-please-config.json"), "utf8"),
  ) as {
    packages: Record<
      string,
      { "extra-files"?: { type: string; path: string }[] }
    >;
  };
  const extraFiles = Object.values(config.packages).flatMap(
    (p) => p["extra-files"] ?? [],
  );

  it.each([
    "packages/plugin/skills/customize/update.md",
    ".claude/skills/customize/update.md",
  ])("lists %s as a generic extra-file", (path) => {
    expect(extraFiles).toContainEqual({ type: "generic", path });
  });
});

describe("pack-install.md on the update path", () => {
  it("says not to follow Record the pack there, and that --record-update writes the ledger with via: update", () => {
    expect(packInstall).toMatch(
      /Do not follow \*\*Record the pack\*\* below on this path/,
    );
    expect(packInstall).toContain("--record-update");
    expect(packInstall).toMatch(/with `via: "update"`/);
  });

  it("covers every other ledger pack whose file the update wrote, deleted or renamed", () => {
    expect(packInstall).toMatch(
      /every other ledger pack whose file the update wrote, deleted or renamed/,
    );
  });
});

describe("update.md -- files the sandbox protects (M3L-349)", () => {
  const between = (from: string, to: string): string =>
    update.slice(update.indexOf(from), update.indexOf(to));
  const step2 = between("2. **Gate", "3. **Verify before");
  const step8 = between("8. **Apply", "9. **Offer");
  const step10 = between("10. **Record", "11. **Report");

  it("anchors every step slice", () => {
    expect(step2).not.toBe("");
    expect(step8).not.toBe("");
    expect(step10).not.toBe("");
  });

  it("step 8 writes with the Write or Edit tool, never a shell cp or redirect, because of the sandbox", () => {
    expect(step8).toMatch(/Write or Edit tool|Write\/Edit tool/);
    expect(step8).toMatch(/never[^.]*shell/i);
    expect(step8).toContain("`cp`");
    expect(step8).toMatch(/redirect/i);
    expect(step8).toMatch(/sandbox/i);
  });

  it("step 8 re-hashes every written path against its staged hash and checks deletions are absent", () => {
    expect(step8).toMatch(/re-hash/i);
    expect(step8).toMatch(/SHA-256/);
    expect(step8).toMatch(/staged[^.]*hash/i);
    expect(step8).toMatch(/deleted[^.]*absent|absent[^.]*deleted/i);
    expect(step8).toMatch(/not applied/i);
  });

  it("step 8 stops before step 10 and keeps the staging when a path is not applied, never passing it as --skipped", () => {
    expect(step8).toMatch(/not applied[^.]*(do not|never|don't)[^.]*step 10/i);
    expect(step8).toMatch(/keep[^.]*\.groundwork\/update\//i);
    expect(step8).toMatch(/refused write[^.]*(never|not)[^.]*--skipped/i);
  });

  it("step 10 opens with the condition that every confirmed entry was applied", () => {
    expect(step10.slice(0, 400)).toMatch(
      /only (when|if)[^.]*step 8[^.]*every confirmed entry[^.]*applied/i,
    );
  });

  it("step 2 advises replacing .claude/skills/customize/ with the Write tool, not a shell copy", () => {
    expect(step2).toContain(".claude/skills/customize/");
    expect(step2).toContain("Write tool");
    expect(step2).toMatch(/not a shell copy/);
  });

  const step7 = between("7. **Branch", "8. **Apply");
  const clauses: readonly [string, string, RegExp][] = [
    [
      "step 8",
      "never asks for a wider sandbox",
      /never ask for a wider sandbox/i,
    ],
    [
      "step 8",
      "hands a refused delete to the user as an exact command for their own terminal",
      /exact command[^.]*own terminal/i,
    ],
    [
      "step 8",
      "checks every path a rename moved away from is absent",
      /path a rename moved away from[^.]*absent/i,
    ],
    [
      "step 8",
      "does not go on to step 9 while a path is not applied",
      /do not go on to step 9/i,
    ],
    [
      "step 8",
      "resumes in the same session by writing only the listed paths and repeating the check",
      /resume in the same session[^.]*write only the listed paths[^.]*repeat this check/i,
    ],
    [
      "step 8",
      "in a later session commits what landed, then re-runs --update and /customize update",
      /later session.{0,200}commit what landed.{0,200}--update.{0,60}\/customize update/i,
    ],
    [
      "step 8",
      "recommends keep yours for a merged or resolved file",
      /merged or resolved[^.]*recommend keep yours/i,
    ],
    [
      "step 7",
      "continues on an existing branch only when it is the current one and the user confirms an unfinished apply",
      /unless[^.]*current branch[^.]*confirms[^.]*unfinished apply/i,
    ],
  ];

  it.each(clauses)("%s %s", (which, _name, pattern) => {
    expect(which === "step 7" ? step7 : step8).toMatch(pattern);
  });
});
