// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Guards the load-bearing clauses of the `/customize add-pack` entry
 * (#377, slice 5): the router in `SKILL.md`, the scoped procedure in
 * `add-pack.md`, the installed-packs ledger step and the generalised preface
 * in `pack-install.md`, the add-pack-only `.groundwork/` classification in
 * `step-0-reconcile.md`, and the rewritten recipe in `step-3-round-1.md`.
 * Matching is done against whitespace-collapsed copies so a phrase doesn't
 * break on the markdown's own line wrapping. A missing file reads as "" so
 * only the assertions that need its text fail. Byte identity with the
 * `.claude/skills/customize/` copy is covered by
 * `customize-skill-sync.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skillDir = join(here, "..", "skills", "customize");

function read(name: string): string {
  const path = join(skillDir, name);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
function flatten(source: string): string {
  return source.replace(/\s+/g, " ");
}

const skillRaw = read("SKILL.md");
const skill = flatten(skillRaw);
const addPackPath = join(skillDir, "add-pack.md");
const addPack = flatten(read("add-pack.md"));
const packInstall = flatten(read("pack-install.md"));
const step0 = flatten(read("step-0-reconcile.md"));
const step3 = flatten(read("step-3-round-1.md"));

/** Text within `radius` characters either side of every occurrence of `needle`. */
function windowsAround(haystack: string, needle: string, radius: number) {
  const windows: string[] = [];
  let from = haystack.indexOf(needle);
  while (from !== -1) {
    windows.push(
      haystack.slice(Math.max(0, from - radius), from + needle.length + radius),
    );
    from = haystack.indexOf(needle, from + needle.length);
  }
  return windows;
}

describe("SKILL.md -- the add-pack routing (merged sub-command router)", () => {
  const frontmatter = skillRaw.slice(0, skillRaw.indexOf("\n---", 4));
  const step0Heading = skillRaw.indexOf("## Step 0");
  const routerStart = skillRaw.indexOf("## Sub-commands (add-pack, update)");
  const router = flatten(skillRaw.slice(routerStart, step0Heading));

  it('declares argument-hint: "[add-pack <name> ... | update]" in the frontmatter', () => {
    expect(frontmatter).toContain(
      'argument-hint: "[add-pack <name> ... | update]"',
    );
  });

  it("mentions adding a pack to an already-set-up project in the frontmatter description", () => {
    expect(flatten(frontmatter)).toMatch(/add a pack/i);
  });

  it("places the sub-commands router section before Step 0", () => {
    expect(step0Heading).toBeGreaterThan(-1);
    expect(routerStart).toBeGreaterThan(-1);
    expect(routerStart).toBeLessThan(step0Heading);
  });

  it("routes when $ARGUMENTS starts with add-pack", () => {
    expect(router).toMatch(/\$ARGUMENTS[^.]*starts with[^.]*add-pack/);
  });

  it("reads add-pack.md in full via a same-directory link", () => {
    expect(skillRaw).toContain("(add-pack.md)");
    expect(router).toMatch(/read \[`add-pack\.md`\]\(add-pack\.md\) in full/i);
  });

  it("follows ONLY the routed file and skips Steps 0-7 entirely", () => {
    expect(router).toMatch(/follow only/i);
    expect(router).toMatch(/skip Steps 0\s*(-|–|—|through|to)\s*7 entirely/i);
  });

  it("otherwise continues with the normal flow below", () => {
    expect(router).toMatch(/otherwise,? continue below/i);
  });

  it("keeps the router small (between 300 and 1600 now that it routes two sub-commands)", () => {
    const bytes = Buffer.byteLength(router, "utf8");
    expect(bytes).toBeGreaterThan(300);
    expect(bytes).toBeLessThanOrEqual(1600);
  });

  it("stays at most 18000 bytes with the router in", () => {
    expect(Buffer.byteLength(skillRaw, "utf8")).toBeLessThanOrEqual(18000);
  });
});

describe("SKILL.md -- Step 0 outline and Step 7 .groundwork/ handling", () => {
  const step7 = skill.slice(skill.indexOf("## Step 7"));
  const outline = skill.slice(
    skill.indexOf("1. Look for `.groundwork/inventory.json`."),
    skill.indexOf("2. **The deep read.**"),
  );

  it("extends the recommended .gitignore block with !.groundwork/installed-packs.json (the ledger is tracked)", () => {
    const block = /```gitignore\n([\s\S]*?)```/.exec(skillRaw)?.[1] ?? "";
    expect(block).toContain(".groundwork/*");
    expect(block).toContain("!.groundwork/adoption-report.md");
    expect(block).toContain("!.groundwork/customization-report.md");
    expect(block.split("\n")).toContain("!.groundwork/installed-packs.json");
  });

  it("says a teammate's clone holds the two reports and the ledger", () => {
    expect(step7).toContain("the two reports and the ledger");
  });

  it("makes an add-pack-only .groundwork/ the exception to the 'interrupted adopt run' sentence in Step 7", () => {
    const windows = windowsAround(step7, "interrupted adopt run", 300);
    expect(windows.length).toBeGreaterThan(0);
    expect(windows.some((w) => w.includes("add-pack"))).toBe(true);
  });

  it("words the add-pack-only case as 'nothing but' the two entries, not 'holding only' (which reads as requiring both)", () => {
    expect(outline).toMatch(
      /nothing but[^.]*`add-pack\/`[^.]*`installed-packs\.json`/i,
    );
    expect(outline).not.toMatch(/holding only `add-pack\/`/);
  });

  it("makes an add-pack-only .groundwork/ an exception in the Step 0 outline too, not an interrupted CLI run", () => {
    expect(outline.length).toBeGreaterThan(0);
    expect(outline).toContain("add-pack");
  });
});

describe("add-pack.md -- existence and framing", () => {
  it("exists beside SKILL.md", () => {
    expect(existsSync(addPackPath)).toBe(true);
  });

  it("tells the agent to read the whole file, like the other step files", () => {
    expect(addPack).toMatch(/Read this whole file/);
  });
});

describe("add-pack.md -- each clause of the scoped procedure", () => {
  // Each row pins one clause: deleting that sentence from add-pack.md fails it.
  it.each([
    [
      "parses names that match ^[a-z][a-z0-9-]*$",
      /names? (must )?match(es)? `\^\[a-z\]\[a-z0-9-\]\*\$`/,
    ],
    ["sorts and de-duplicates the names", /sorted,? (and )?de-duplicated/],
    [
      "with no names given, asks which staged packs under .groundwork/add-pack/ to install, listing them",
      /(none|no names?) (is |are )?given[^.]*(ask|asks)[^.]*\.groundwork\/add-pack\//i,
    ],
    [
      "requires .groundwork/add-pack/<name>/plan.json for each pack",
      /require[^.]*`\.groundwork\/add-pack\/<name>\/plan\.json`/i,
    ],
    [
      "a missing plan.json says to run npx @monte3l/groundwork . --add-pack <name> first and stops for that pack",
      /`npx @monte3l\/groundwork \. --add-pack <name>` first and stop/i,
    ],
    [
      "gates on plan.schemaVersion and understands schema 1",
      /plan\.schemaVersion[^.]*schema 1/,
    ],
    [
      "a higher schemaVersion stops, changes nothing and tells the user to update the plugin",
      /higher[^.]*stop[^.]*change nothing[^.]*update the plugin/i,
    ],
    [
      "requires plan.kind to be m3l-groundwork/add-pack-plan",
      /`plan\.kind` must be `m3l-groundwork\/add-pack-plan`/,
    ],
    [
      "verifies every staged file's sha256 against plan.staged (shasum -a 256 or node -e)",
      /`shasum -a 256`[^.]*`node -e`[^.]*`plan\.staged`/,
    ],
    [
      "verifies pack.json.staged's own hash too",
      /`pack\.json\.staged`[^.]*`plan\.staged`|`plan\.staged`[^.]*`pack\.json\.staged`/,
    ],
    [
      "checks plan.targetDir resolves to the current project",
      /`plan\.targetDir` resolves to the current project/,
    ],
    [
      "re-checks plan.installation.status against the project (a pack installed meanwhile)",
      /`plan\.installation\.status`[^.]*(still|meanwhile)/i,
    ],
    [
      "uses the bytes read during verification for the install",
      /use the bytes (you )?read (here|in this step)/i,
    ],
    [
      "shows the plan's fields verbatim and without paraphrasing",
      /verbatim and without paraphras/i,
    ],
    [
      "shows plan.fileConflicts as the divergent files",
      /`plan\.fileConflicts`[^.]*divergent/i,
    ],
    ["shows plan.wiringObservations", /`plan\.wiringObservations`/],
    ["shows plan.requires (missing paths)", /`plan\.requires`[^.]*missing/i],
    ["shows the proposed plan.tokens", /proposed `plan\.tokens`/i],
    ["shows any plan.undetermined notes", /`plan\.undetermined`/],
    [
      "asks one AskUserQuestion per pack: install or skip",
      /one `AskUserQuestion` per pack[^.]*install or skip/i,
    ],
    ["also asks the token values to use", /token values/i],
    [
      "asks keep-theirs / take-groundwork's / merge per divergent file",
      /keep[- ]theirs[^.]*take[- ]groundwork's[^.]*merge/i,
    ],
    [
      "treats a dismissed question as skip (nothing installed)",
      /dismissed[^.]*"?skip"?[^.]*nothing installed/i,
    ],
    [
      "writes nothing to a project file before the question is answered",
      /Nothing is written to a project file before this/,
    ],
    [
      "installs each confirmed pack by reading and following pack-install.md in full with the add-pack staging root",
      /\[`pack-install\.md`\]\(pack-install\.md\) in full[^.]*`\.groundwork\/add-pack\/<name>\/`/,
    ],
    [
      "prints the pack's setupSteps and offers to run them",
      /`setupSteps`[^.]*offer/i,
    ],
    ["never runs setupSteps unasked", /never run them unasked/i],
    [
      "runs the project's gate (pnpm verify, or the project's own equivalent for an adopted project)",
      /`pnpm verify`[^.]*(project's own equivalent|its own equivalent)/i,
    ],
    [
      "reports a gate failure honestly rather than hiding it",
      /report[^.]*honestly/i,
    ],
    [
      "writes the ledger entry per pack-install.md's recording step",
      /ledger[^.]*(pack-install\.md|Record the pack)/i,
    ],
    [
      "deletes ONLY .groundwork/add-pack/<name>/ for each installed pack",
      /delete only `\.groundwork\/add-pack\/<name>\/`/i,
    ],
    [
      "also deletes .groundwork/add-pack/ itself when it is now empty",
      /`\.groundwork\/add-pack\/` itself if it is now empty/,
    ],
    ["a skipped pack keeps its staging", /skipped pack keeps its staging/i],
    [
      "never touches another pack's staging",
      /never touch(es)? (another|any other) pack's staging/i,
    ],
    [
      "the final report notes a Claude Code restart may be needed for new hooks",
      /restart[^.]*hooks/i,
    ],
  ])("%s", (_label, pattern) => {
    expect(addPack).toMatch(pattern);
  });

  it.each(["__proto__", "constructor", "prototype"])(
    "the prototype-key check on pack.json.staged wiring names %s and stops, changing nothing",
    (key) => {
      expect(addPack).toContain(`\`${key}\``);
      expect(addPack).toMatch(
        /`__proto__`[^.]*`constructor`[^.]*`prototype`[^.]*stop[^.]*change nothing/i,
      );
    },
  );

  it("treats an over-cap as a WARNING, never a blocker", () => {
    const windows = windowsAround(addPack, "`plan.caps`", 250);
    expect(windows.length).toBeGreaterThan(0);
    expect(
      windows.some((w) => /warning/i.test(w) && /never a blocker/i.test(w)),
    ).toBe(true);
  });

  describe("install-time re-compare, plan.fileConflicts shape and early ledger check", () => {
    const verify = addPack.slice(
      addPack.indexOf("`shasum -a 256`") - 900,
      addPack.indexOf("Show the plan, verbatim"),
    );

    it("step 3 re-compares every target path against the staged bytes/plan at install time (files created or changed since staging)", () => {
      expect(verify).toMatch(/re-(compare|check)[^.]*every target path/i);
      expect(verify).toMatch(
        /(since|after)[^.]*(staged|staging)|(staged|staging)[^.]*(since|after)/i,
      );
    });

    it("a file whose current state differs from the plan is treated as divergent and asked about in the per-file question", () => {
      expect(verify).toMatch(
        /differs from[^.]*`plan\.fileConflicts`[^.]*divergent[^.]*ask/i,
      );
    });

    it("never installs over a changed file without that per-file decision", () => {
      expect(verify).toMatch(
        /(no|never)[^.]*(install|overwr)[^.]*(changed|differs)[^.]*(without|until)[^.]*(decision|answer)/i,
      );
    });

    it("describes plan.fileConflicts as per-file status entries (absent, identical, divergent), shown for the divergent ones", () => {
      const window = windowsAround(addPack, "`plan.fileConflicts`", 400).join(
        " ",
      );
      expect(window).toMatch(/absent/i);
      expect(window).toMatch(/identical/i);
      expect(window).toMatch(/divergent/i);
      expect(window).toMatch(/relPath/);
    });

    it("gets file contents by reading the project file and the staged file, not from the plan", () => {
      expect(addPack).toMatch(
        /read both the project file and the staged file/i,
      );
    });

    it("no longer claims fileConflicts carries 'the project's version and the pack's'", () => {
      expect(addPack).not.toMatch(/each with the project's version/i);
    });

    it("validates the existing ledger BEFORE the per-pack question, stopping with nothing written", () => {
      const ledgerRead = addPack.search(
        /installed-packs\.json`?[^.]*(before|early|first)/i,
      );
      expect(ledgerRead).toBeGreaterThan(-1);
      expect(ledgerRead).toBeLessThan(addPack.indexOf("**Confirm,"));
      expect(addPack).toMatch(
        /installed-packs\.json[^.]*(invalid|higher)[^.]*(prototype|__proto__)[^.]*stop[^.]*(before|nothing)/i,
      );
    });
  });

  describe("step 3 when no command can run to hash the staged files", () => {
    const verify = addPack.slice(
      addPack.indexOf("`shasum -a 256`") - 900,
      addPack.indexOf("Show the plan, verbatim"),
    );
    // The clause that opens with "no command can run" up to the end of step 3.
    const noCommand = verify.slice(
      verify.search(/no command can (run|execute)/i),
    );

    it("never offers, suggests or accepts continuing without the hash check", () => {
      expect(noCommand).toMatch(
        /(do not|don't|never)[^.]*(offer|suggest)[^.]*(continu|proceed|install)[^.]*without[^.]*(check|verif|hash)/i,
      );
    });

    it("tells the user to re-run /customize add-pack <name> in a session where a command can run", () => {
      expect(noCommand).toMatch(
        /re-run[^.]*`?\/customize add-pack <name>`?[^.]*where a command can run/i,
      );
    });

    it("still stops with nothing installed and the staging kept", () => {
      expect(noCommand).toMatch(/stop/i);
      expect(noCommand).toMatch(/nothing is installed/i);
      expect(noCommand).toMatch(/staging[^.]*(kept|remains|left|intact)/i);
    });

    it("carries no wording that invites an override ('unless ...')", () => {
      expect(noCommand).not.toMatch(
        /unless (the user|you|they|he|she|told|asked|accept)/i,
      );
    });
  });

  it("verifies hashes before showing anything verbatim (ordering of the steps)", () => {
    const hash = addPack.indexOf("`shasum -a 256`");
    const display = addPack.indexOf("verbatim");
    expect(hash).toBeGreaterThan(-1);
    expect(display).toBeGreaterThan(hash);
  });
});

describe("add-pack.md -- what it forbids (negative clauses)", () => {
  it.each([
    "interview",
    "Step 0",
    "Round 2",
    "adoption-decisions.json",
    "customization-report.md",
  ])("every mention of %s sits in a skip/never/no context", (term) => {
    const windows = windowsAround(addPack, term, 160);
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) {
      expect(w).toMatch(/\b(skip|skips|never|not|no|without|forbid)/i);
    }
  });

  it("states it skips the interview, Step 0 reconcile, Round 2 and Step 7's report", () => {
    expect(addPack).toMatch(
      /skip[^.]*interview[^.]*Step 0[^.]*Round 2[^.]*Step 7/i,
    );
  });

  it("never writes adoption-decisions.json or customization-report.md", () => {
    expect(addPack).toMatch(
      /never writes?[^.]*`adoption-decisions\.json`[^.]*`customization-report\.md`/i,
    );
  });
});

describe("pack-install.md -- generalised for both paths", () => {
  it("has a 'Where the staged copy lives' preface naming both staging roots", () => {
    expect(packInstall).toContain("Where the staged copy lives");
    const idx = packInstall.indexOf("Where the staged copy lives");
    const preface = packInstall.slice(idx, idx + 900);
    expect(preface).toContain(".groundwork/packs/<name>/");
    expect(preface).toContain(".groundwork/add-pack/<name>/");
    expect(preface).toContain("plan.json");
    expect(preface).toContain("inventory");
    expect(preface).toContain(".staged");
  });

  it("places the preface before the moved procedure's first sentence", () => {
    const preface = packInstall.indexOf("Where the staged copy lives");
    expect(preface).toBeGreaterThan(-1);
    expect(preface).toBeLessThan(
      packInstall.indexOf("Before installing, check the pack's own `modes`"),
    );
  });

  it("has a 'Project shape' note naming a CLI-bootstrapped project's markers", () => {
    expect(packInstall).toContain("Project shape");
    expect(packInstall).toContain("bin/verify.mjs");
    expect(packInstall).toContain("bin/lib/verify-steps.packs.json");
  });

  it.each([
    [
      "hooks merged entry by entry, add-only, into .claude/settings.json",
      /`\.claude\/settings\.json`[^.]*`hooks`[^.]*entry by entry[^.]*add-only/i,
    ],
    [
      "settingsTopLevel only when the key is absent or identical, otherwise ask",
      /`settingsTopLevel`[^.]*only when the key is absent or identical[^.]*ask/i,
    ],
    [
      "package.json scripts are add-only and a different existing script is a collision to ask about",
      /`package\.json`[^.]*`scripts`[^.]*add-only[^.]*collision[^.]*ask/i,
    ],
    [
      "verify-steps.packs.json is appended by id; the same id with different content is a collision",
      /`bin\/lib\/verify-steps\.packs\.json`[^.]*append[^.]*by `id`[^.]*same `?id`? with different content is a collision/i,
    ],
    [
      "any other project keeps the 'translate by hand against the project's real gate' text",
      /other project[^.]*translate[^.]*by hand[^.]*real gate/i,
    ],
  ])("project shape: %s", (_label, pattern) => {
    expect(packInstall).toMatch(pattern);
  });

  it("ends with a FINAL 'Record the pack' step writing .groundwork/installed-packs.json", () => {
    const idx = packInstall.indexOf("Record the pack");
    expect(idx).toBeGreaterThan(-1);
    expect(packInstall.slice(idx)).toContain(
      ".groundwork/installed-packs.json",
    );
    // Final: no other markdown heading follows the record step's own.
    expect(packInstall.slice(idx + 1)).not.toMatch(/(^|\s)#{1,3} (?!Record)/);
  });

  describe("the ledger rules", () => {
    const idx = packInstall.indexOf("Record the pack");
    const ledger = idx === -1 ? "" : packInstall.slice(idx);

    it.each([
      ["reads the existing ledger first", /read the existing ledger first/i],
      [
        "an absent ledger starts as { schemaVersion: 1, packs: [] }",
        /absent[^.]*`\{ "schemaVersion": 1, "packs": \[\] \}`/i,
      ],
      [
        "invalid JSON, an unknown or higher schemaVersion or a prototype-sensitive name => stop, show it, never overwrite",
        /invalid JSON[^.]*schemaVersion[^.]*(prototype|__proto__)[^.]*stop[^.]*show[^.]*never overwrite/i,
      ],
      [
        "adds the entry or REPLACES the entry of the same name (reinstall)",
        /replace[^.]*(entry )?of the same name/i,
      ],
      [
        "keeps the other entries semantically unchanged (the ledger is re-serialised)",
        /other entries[^.]*semantically unchanged/i,
      ],
      [
        "sha256 is null for a file the user kept theirs on",
        /`sha256`[^.]*`null`[^.]*kept (theirs|their)/i,
      ],
      [
        "files[].sha256 is the hash of the installed bytes",
        /sha256[^.]*installed bytes/i,
      ],
      [
        "manifestSha256 is the hash of pack.json.staged",
        /`manifestSha256`[^.]*`pack\.json\.staged`/,
      ],
      [
        "cliVersion comes from plan.cliVersion or inventory.cliVersion",
        /`cliVersion`[^.]*`plan\.cliVersion`[^.]*`inventory\.cliVersion`/,
      ],
      [
        "records wiring applied and skipped (with a reason) and dropped files (with a reason)",
        /`applied`[^.]*`skipped`[^.]*reason[^.]*`dropped`[^.]*reason/i,
      ],
    ])("%s", (_label, pattern) => {
      expect(ledger).toMatch(pattern);
    });

    it("no longer claims the other entries stay byte-for-byte (the ledger is re-serialised)", () => {
      expect(ledger).not.toMatch(/other entries[^.]*byte-for-byte/i);
    });

    it.each(["add-pack", "adopt-round-1", "fresh"])(
      "documents the via value %s",
      (via) => {
        expect(ledger).toContain(`"${via}"`);
      },
    );

    it.each(["installedAt", "files", "wiring"])(
      "names the entry field %s",
      (field) => {
        expect(ledger).toContain(`\`${field}\``);
      },
    );

    it("says only /customize writes the ledger", () => {
      expect(ledger).toMatch(/only[^.]*\/customize[^.]*writes?|written only/i);
    });
  });
});

describe("step-0-reconcile.md -- an add-pack-only .groundwork/ is not an interrupted run", () => {
  const slice01 = step0.slice(
    step0.indexOf("1. Look for `.groundwork/inventory.json`."),
    step0.indexOf("2. **The deep read.**"),
  );

  it("classifies .groundwork/ after ignoring the two entries add-pack/ and installed-packs.json", () => {
    expect(slice01).toMatch(
      /ignor[^.]*`add-pack\/`[^.]*`installed-packs\.json`/i,
    );
  });

  it("no inventory and nothing else => NOT an interrupted run: continue on the fresh path with the git rev-list guard", () => {
    expect(slice01).toMatch(/not an interrupted run[^.]*fresh path/i);
    expect(slice01).toContain("git rev-list -n1 HEAD");
  });

  it("mentions a pending add-pack/*/plan.json: pack(s) staged, run /customize add-pack <name>", () => {
    expect(slice01).toContain("add-pack/*/plan.json");
    expect(slice01).toMatch(/pack\(s\) staged[^"]*\/customize add-pack <name>/);
  });

  it("counts installed-packs.json as a tracked file in the existing clone bullet", () => {
    const start = slice01.indexOf("a clone of an adopted project");
    const end = slice01.indexOf("a previous CLI adopt run did not complete");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(slice01.slice(start, end)).toContain("installed-packs.json");
  });

  it("keeps anything else as the interrupted-run bullet", () => {
    expect(slice01).toContain("a previous CLI adopt run did not complete");
    expect(slice01).toContain("Stop. Never fall through to the fresh flow");
  });

  it("keeps the 'anything else' arm reachable: the interrupted-run bullet is introduced as the remaining case", () => {
    const idx = slice01.indexOf("a previous CLI adopt run did not complete");
    expect(idx).toBeGreaterThan(-1);
    expect(slice01.slice(Math.max(0, idx - 400), idx)).toMatch(
      /anything else|any other|otherwise|but `\.groundwork\/` exists/i,
    );
  });
});

describe("step-0-reconcile.md -- the interrupted-run advice spares the ledger and pending staging", () => {
  const idx = step0.indexOf("a previous CLI adopt run did not complete");
  const bullet = step0.slice(idx, idx + 900);

  it("says to delete everything in .groundwork/ EXCEPT installed-packs.json and add-pack/", () => {
    expect(bullet).toMatch(
      /delete everything in `\.groundwork\/` except `installed-packs\.json`/i,
    );
    for (const kept of [
      "groundwork.lock.json",
      "answers.json",
      "base/",
      "update/",
      "add-pack/",
    ]) {
      expect(bullet).toContain(`\`${kept}\``);
    }
  });

  it("no longer advises deleting the whole .groundwork/", () => {
    expect(bullet).not.toContain("delete `.groundwork/` and run");
  });
});

describe("step-0-reconcile.md -- 0.4(c) honours the installed-packs ledger", () => {
  const confirm = step0.slice(
    step0.indexOf("4. **Confirm.**"),
    step0.indexOf("5. **Record the confirmed decisions**"),
  );
  const packChoice = confirm.slice(confirm.indexOf("(c) **which pack(s)"));

  it("finds the 0.4(c) slice", () => {
    expect(confirm.length).toBeGreaterThan(0);
    expect(packChoice.length).toBeGreaterThan(0);
  });

  it("marks packs listed in a valid .groundwork/installed-packs.json as installed and does not offer them again unless the user asks to reinstall", () => {
    expect(packChoice).toMatch(
      /`\.groundwork\/installed-packs\.json`[^.]*(exists|present)[^.]*valid[^.]*installed[^.]*not offered again[^.]*reinstall/i,
    );
  });

  it("shows an invalid ledger to the user and never overwrites it silently", () => {
    expect(packChoice).toMatch(
      /invalid ledger[^.]*(shown|show)[^.]*never overwritten silently/i,
    );
  });
});

describe("step-3-round-1.md -- the add-pack recipe replaces the adopt re-run recipe", () => {
  it("tells the user to run npx @monte3l/groundwork . --add-pack <name>, then /customize add-pack <name>", () => {
    expect(step3).toMatch(
      /`npx @monte3l\/groundwork \. --add-pack <name>`[^.]*`\/customize add-pack <name>`/,
    );
  });

  it("no longer says to re-run the CLI against a non-empty directory so it auto-detects adopt mode", () => {
    expect(step3).not.toContain(
      "re-run the CLI against this now-non-empty directory",
    );
    expect(step3).not.toContain("it auto-detects adopt mode");
    expect(step3).not.toContain("will offer the pack through the adopt path");
    expect(step3).not.toMatch(/To add a pack after the fact, re-run the CLI/);
  });

  it("keeps the Packs bullet's statement that a fresh bootstrap's packs were installed by the CLI at --pack time", () => {
    expect(step3).toContain("--pack <name>` invocation time");
  });

  it('records the ledger with via: "adopt-round-1" in the adopt Round 1 packs bullet', () => {
    const idx = step3.indexOf("[`pack-install.md`](pack-install.md)");
    expect(idx).toBeGreaterThan(-1);
    const tail = step3.slice(idx, idx + 700);
    expect(tail).toContain("installed-packs.json");
    expect(tail).toContain('via: "adopt-round-1"');
  });
});

describe("the fresh-mode record (lock, base snapshot, ledger) in the skill text", () => {
  const ignored = [
    "add-pack/",
    "update/",
    "installed-packs.json",
    "groundwork.lock.json",
    "answers.json",
    "base/",
  ];
  const outline = skill.slice(
    skill.indexOf("1. Look for `.groundwork/inventory.json`."),
    skill.indexOf("2. **The deep read.**"),
  );
  const step0Classify = step0.slice(
    step0.indexOf("1. Look for `.groundwork/inventory.json`"),
    step0.indexOf("Absent, and no"),
  );

  it.each(ignored)(
    "step-0-reconcile.md Step 0.1 ignores %s when classifying",
    (entry) => {
      expect(step0Classify).toContain(`\`${entry}\``);
      expect(step0Classify).toMatch(/ignoring/i);
    },
  );

  it.each(ignored)(
    "SKILL.md's Step 0 outline names %s as the fresh-path exemption",
    (entry) => {
      expect(outline).toContain(`\`${entry}\``);
      expect(outline).toMatch(/nothing but/i);
    },
  );

  it("SKILL.md's recommended .gitignore block keeps the lock, the answers file and base/ tracked", () => {
    const block = /```gitignore\n([\s\S]*?)```/.exec(skillRaw)?.[1] ?? "";
    const lines = block.split("\n");
    expect(lines).toContain("!.groundwork/groundwork.lock.json");
    expect(lines).toContain("!.groundwork/answers.json");
    expect(lines).toContain("!.groundwork/base/");
  });

  it("pack-install.md says the CLI writes via: fresh ledger entries at bootstrap and no longer says it writes no ledger", () => {
    expect(packInstall).not.toMatch(/which writes no ledger itself/);
    expect(packInstall).not.toMatch(/this skill does not write it today/);
    const windows = windowsAround(packInstall, '"fresh"', 400);
    expect(windows.length).toBeGreaterThan(0);
    expect(
      windows.some((w) => /CLI (writes|records)[^.]*(ledger|entr)/i.test(w)),
    ).toBe(true);
  });

  it("pack-install.md still names add-pack and adopt-round-1 as the skill's own via values", () => {
    expect(packInstall).toContain('`"add-pack"`');
    expect(packInstall).toContain('`"adopt-round-1"`');
  });

  it("keeps SKILL.md at most 18000 bytes", () => {
    expect(Buffer.byteLength(skillRaw, "utf8")).toBeLessThanOrEqual(18000);
  });
});

describe("pack-install.md -- files the sandbox protects (M3L-369)", () => {
  const between = (text: string, from: string, to?: string): string => {
    const start = text.indexOf(from);
    if (start === -1) return "";
    const end = to === undefined ? -1 : text.indexOf(to, start);
    return end === -1 ? text.slice(start) : text.slice(start, end);
  };
  const section = between(
    packInstall,
    "## Write with the file tools, then check",
    "## Update an installed pack",
  );
  const record = between(packInstall, "## Record the pack");

  it("anchors the section, and places it before the update section", () => {
    expect(section).not.toBe("");
    expect(record).not.toBe("");
    expect(
      packInstall.indexOf("## Write with the file tools, then check"),
    ).toBeLessThan(packInstall.indexOf("## Update an installed pack"));
  });

  const clauses: readonly [string, RegExp][] = [
    [
      "writes every file and wiring edit with the Write or Edit tool",
      /every file and (every )?wiring edit[^.]*(Write or Edit tool|Write\/Edit tool)/i,
    ],
    ["never uses a shell command such as cp", /never[^.]*shell[^.]*`cp`/i],
    [
      "gives the sandbox as the reason: it can make paths read-only for shell commands",
      /sandbox can make.{0,200}read-only.{0,100}shell/i,
    ],
    [
      "writes the pack's files first and checks them, then the wiring, so no hook is registered with a missing file",
      /files first[^.]*check them[^.]*only then[^.]*wiring[^.]*hook whose file is missing/i,
    ],
    [
      "reads each file back and compares its content when no command can run, reporting the hash check was skipped",
      /no command can run[^.]*read each file back[^.]*compare[^.]*content[^.]*hash check was skipped/i,
    ],
    [
      "asks whether to leave out a path the user declined, and only an explicit yes records it as dropped or skipped",
      /declined a write[^.]*ask whether to leave that path out[^.]*explicit yes[^.]*`dropped`[^.]*`skipped`/i,
    ],
    [
      "stops counting a left-out path as not applied",
      /stops? counting as not applied/i,
    ],
    [
      "skips a hook's wiring when its file is left out",
      /leaving out a hook's file also skips its wiring/i,
    ],
    [
      "does not report the pack as installed while a path is not applied",
      /not applied[^.]*do not report it as installed/i,
    ],
    [
      "on a same-session resume carries on with the steps that were skipped",
      /same session[^.]*write only the listed paths[^.]*repeat this check[^.]*carry on with the steps that were skipped/i,
    ],
    ["never asks for a wider sandbox", /never ask for a wider sandbox/i],
    [
      "hands a refused delete to the user as an exact command for their own terminal",
      /refused delete[^.]*exact command[^.]*own terminal/i,
    ],
    [
      "re-hashes every written file against the SHA-256 of the bytes meant to be written, after token substitution",
      /re-hash[^.]*every (written )?file[^.]*SHA-256[^.]*bytes[^.]*after token substitution/i,
    ],
    ["reads back each wiring edit", /read back (each|every) wiring edit/i],
    [
      'calls a path that fails "not applied"',
      /a path that fails is \*\*not applied\*\*/i,
    ],
    [
      "does not record the pack while any path is not applied",
      /not applied[^.]*do not record the pack/i,
    ],
    [
      "keeps the staging while any path is not applied",
      /not applied[^.]*keep (its|the) staging/i,
    ],
    ["lists each path with its error", /list each path[^.]*with its error/i],
    ["stops for that pack", /stop for that pack/i],
    [
      "never records a refused write as dropped or skipped",
      /refused write[^.]*never[^.]*`dropped`[^.]*`skipped`/i,
    ],
    [
      "resumes in the same session by writing only the listed paths and repeating the check",
      /same session[^.]*write only the listed paths[^.]*repeat (this|the) check/i,
    ],
  ];
  it.each(clauses)("the section %s", (_name, pattern) => {
    expect(section).toMatch(pattern);
  });

  it("Record the pack opens by saying it runs only when that check passed", () => {
    expect(record.slice(0, 400)).toMatch(
      /only (when|if)[^.]*check[^.]*passed/i,
    );
  });
});

describe("add-pack.md -- a pack with a path not applied (M3L-369)", () => {
  const between = (from: string, to: string): string => {
    const start = addPack.indexOf(from);
    return start === -1 ? "" : addPack.slice(start, addPack.indexOf(to, start));
  };
  const step6 = between("6. **Install", "7. **Print");
  const step9 = between("9. **Write the ledger", "10. **Clean");
  const step10 = between("10. **Clean", "11. **Report");

  it("anchors every step slice", () => {
    expect(step6).not.toBe("");
    expect(step9).not.toBe("");
    expect(step10).not.toBe("");
  });

  const clauses: readonly [string, string, RegExp][] = [
    [
      "step 6",
      "names the check by pack-install.md's section heading",
      /Write with the file tools, then check/,
    ],
    [
      "step 6",
      "skips steps 7 to 10 for a pack with a path not applied",
      /not applied[^.]*skips? steps 7 to 10/i,
    ],
    [
      "step 6",
      "keeps the staging of a pack with a path not applied",
      /not applied[^.]*keeps? (its|the) staging/i,
    ],
    [
      "step 6",
      "resumes in a later session with /customize add-pack <name>",
      /later session[^.]*run `\/customize add-pack <name>` again/i,
    ],
    [
      "step 6",
      "offers the files that landed as changed files",
      /files that landed[^.]*offered as changed files/i,
    ],
    [
      "step 6",
      "says take groundwork's is right unless merged by hand",
      /take groundwork's is right unless[^.]*merged by hand/i,
    ],
    [
      "step 9",
      "writes the ledger entry only for a pack whose check passed",
      /only for a pack whose check passed/i,
    ],
    [
      "step 10",
      "deletes staging only for a recorded pack",
      /only.{0,200}recorded pack/i,
    ],
  ];
  const slices = (which: string): string =>
    which === "step 6" ? step6 : which === "step 9" ? step9 : step10;
  it.each(clauses)("%s %s", (which, _name, pattern) => {
    expect(slices(which)).toMatch(pattern);
  });

  it("step 11 reports each path that was not applied with its error", () => {
    const step11 = addPack.slice(addPack.indexOf("11. **Report"));
    expect(step11).not.toBe("");
    expect(step11).toMatch(/each path that was not applied with its error/i);
  });
});

describe("step-0-reconcile.md -- files the sandbox protects (M3L-369)", () => {
  it("tells the user to install the plugin and run /groundwork:customize instead of a 1.x project-local copy, and to delete the old copy in their own terminal, which discards its edits", () => {
    expect(step0).toMatch(
      /neither `\/plugin update` nor the CLI refreshes it\.\s+Have the user install\s+the plugin \(`claude plugin marketplace add monte3l\/m3l-plugins`, then\s+`claude plugin install groundwork@monte3l`\) and run\s+`\/groundwork:customize` instead\./i,
    );
    expect(step0).toMatch(
      /delete the old copy in their own\s+terminal, which discards any edits the project made to it/i,
    );
  });

  it("says a write refused by the sandbox or a permission error is not a drop", () => {
    expect(step0).toMatch(
      /a write that was refused by the sandbox or a permission error is not a drop/i,
    );
  });
});
