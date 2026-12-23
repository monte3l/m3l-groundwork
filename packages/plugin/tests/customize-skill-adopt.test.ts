// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Guards specific load-bearing sentences in
 * `packages/plugin/skills/customize/SKILL.md`'s Step 0: the incomplete-run
 * rule (an absent inventory beside an existing `.groundwork/` must stop,
 * never fall through to the fresh-bootstrap flow) and the staged-baseline
 * verification contract (sha256 over raw bytes, path containment, read
 * each file once, never fall back to `templateRoot` for schema 5+). Byte
 * identity with the `.claude/skills/customize/` copy is already covered by
 * `customize-skill-sync.test.ts`; this file only asserts the *content* of
 * the canonical `packages/plugin` copy. Matching is done against a
 * whitespace-collapsed copy of the file so a multi-word phrase assertion
 * doesn't break on the markdown's own line wrapping.
 */
import { describe, expect, it } from "vitest";
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skillPath = join(here, "..", "skills", "customize", "SKILL.md");
// Step 0, Step 3 and the staged-pack install procedure live in sibling files
// (SKILL.md links to them, to stay under the post-compaction re-injection cap),
// so the contract text spans all of them, add-pack.md (the scoped add-pack
// procedure) included so the exactly-once regression guards keep covering it.
// A missing file reads as "" so only the tests that need its text fail.
const raw = [
  join(here, "..", "skills", "customize", "step-0-reconcile.md"),
  join(here, "..", "skills", "customize", "step-3-round-1.md"),
  join(here, "..", "skills", "customize", "pack-install.md"),
  skillPath,
  join(here, "..", "skills", "customize", "add-pack.md"),
]
  .map((path) => (existsSync(path) ? readFileSync(path, "utf8") : ""))
  .join("\n");
const text = raw.replace(/\s+/g, " ");
// The staged-pack install procedure lives in pack-install.md beside SKILL.md.
// A missing file reads as "" so only the tests that need its text fail.
const packInstallPath = join(
  here,
  "..",
  "skills",
  "customize",
  "pack-install.md",
);
const packInstallFlat = existsSync(packInstallPath)
  ? readFileSync(packInstallPath, "utf8").replace(/\s+/g, " ")
  : "";

describe("SKILL.md Step 0 -- incomplete-run rule", () => {
  it("tells the agent to stop and never fall through to the fresh flow when an inventory is absent but .groundwork/ exists", () => {
    expect(text).toContain("a previous CLI adopt run did not complete");
    expect(text).toContain("Stop. Never fall through to the fresh flow");
  });

  it("names the exact re-run command and says to change nothing", () => {
    expect(text).toContain("npx @monte3l/groundwork .");
    expect(text).not.toContain("@rc");
    expect(text).toContain("Change nothing.");
  });
});

describe("SKILL.md Step 0 -- staged baseline verification contract", () => {
  it("extracts the documented node -e command and runs it, matching node:crypto's own sha256 of the same raw bytes", () => {
    const match = /`(node -e [^`]+)`/.exec(raw);
    expect(match).not.toBeNull();
    const template = match?.[1] ?? "";
    expect(template).toContain("<file>");
    // "POSIX shell" is prose ahead of the command, not inside the extracted
    // template itself.
    expect(text).toContain("POSIX shell");

    if (process.platform === "win32") {
      // sh -c is not a POSIX shell on win32 -- nothing further to run there.
      return;
    }

    const dir = mkdtempSync(join(tmpdir(), "skill-sha256-"));
    try {
      const fixture = join(dir, "fixture.bin");
      // CRLF plus a non-UTF8 byte (0xff): proves the command hashes raw
      // bytes, with no end-of-line normalization or text decoding.
      const bytes = Buffer.from([0x0d, 0x0a, 0xff, 0x41, 0x0d, 0x0a]);
      writeFileSync(fixture, bytes);

      // The fixture path is passed as a real shell positional argument
      // ($1), never spliced into the command string via String.replace --
      // a path containing a space, `$&`, or a quote would otherwise either
      // be word-split or trigger parameter expansion. See the dedicated
      // test below for a fixture path that actually exercises this.
      const command = template.replace("<file>", '"$1"');
      const output = execFileSync("sh", ["-c", command, "sh", fixture], {
        encoding: "utf8",
      });

      const expected = createHash("sha256").update(bytes).digest("hex");
      expect(output.trim()).toBe(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hashes a fixture whose directory name contains a space and '$&', proving the path is passed as a shell argument rather than spliced into the command string", () => {
    const match = /`(node -e [^`]+)`/.exec(raw);
    const template = match?.[1] ?? "";

    if (process.platform === "win32") {
      // sh -c is not a POSIX shell on win32 -- nothing further to run there.
      return;
    }

    const dir = mkdtempSync(join(tmpdir(), "skill sha256 $& -"));
    try {
      const fixture = join(dir, "fixture.bin");
      const bytes = Buffer.from([0x41, 0x42, 0x43]);
      writeFileSync(fixture, bytes);

      const command = template.replace("<file>", '"$1"');
      const output = execFileSync("sh", ["-c", command, "sh", fixture], {
        encoding: "utf8",
      });

      const expected = createHash("sha256").update(bytes).digest("hex");
      expect(output.trim()).toBe(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires the staged name to equal path + suffix, a relative path, and no .. segment", () => {
    // The suffix is the literal ".staged" the skill itself documents, not a
    // value read back out of the untrusted inventory.
    expect(text).toContain('staged === path + ".staged"');
    expect(text).toContain("free of any");
    expect(text).toContain("segment");
  });

  it("says the raw bytes are hashed and each staged file is read once", () => {
    expect(text).toContain("raw bytes");
    expect(text).toContain("once");
  });

  it("forbids falling back to inventory.templateRoot except for a schema 1-4 inventory", () => {
    expect(text).toContain("Never fall back to");
    expect(text).toContain("inventory.templateRoot");
    expect(text).toContain("schema 1-4 inventory only");
  });

  it("states plainly what a passing check does NOT prove", () => {
    expect(text).toContain("does");
    expect(text).toContain("prove the files are untampered");
  });
});

describe("SKILL.md Step 0 -- staged baseline verification details", () => {
  it("requires stagedBaseline.dir and suffix to equal the documented literals exactly", () => {
    expect(text).toContain(
      "stagedBaseline.dir` must equal `.groundwork/baseline` exactly",
    );
    expect(text).toContain(
      "stagedBaseline.suffix` must equal `.staged` exactly",
    );
  });

  it("requires path to carry no backslash or colon (a Windows-shaped path smuggled into a POSIX-only field)", () => {
    expect(text).toContain("path` contains a `\\` or a `:`");
  });

  it("repeats the 'was never adopted' phrase used by the incomplete-run rule's fresh-vs-adopted branch (not a verification-failure message)", () => {
    // This phrase lives in Step 0's "absent inventory but .groundwork/
    // exists" branch (see the "incomplete-run rule" describe block above),
    // not in the staged-baseline verification-failure message -- this test
    // only pins that the exact wording survives, wherever it lives.
    expect(text).toContain("was never adopted");
  });
});

describe("SKILL.md Step 0.1 section (heading-scoped: '1. Look for' through '2. **The deep read.**')", () => {
  const sectionStart = text.indexOf("1. Look for");
  const sectionEnd = text.indexOf("2. **The deep read.**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.1 section markers ('1. Look for' / '2. **The deep read.**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  it("states the absent/stagedBaseline.files disagreement rule INSIDE Step 0.1, not deferred to Step 3", () => {
    expect(section).toContain("`absent`");
    expect(section).toContain("`stagedBaseline.files`");
    expect(section).toContain("disagree");
  });

  it("names the literal staged-file path .groundwork/baseline/<staged>", () => {
    expect(section).toContain(".groundwork/baseline/<staged>");
  });

  it('rejects a path of "" or "." in the path validation list', () => {
    const validationStart = section.indexOf(
      "For every entry of `inventory.stagedBaseline.files`",
    );
    const validationEnd = section.indexOf(
      "Read each staged file at",
      validationStart,
    );
    expect(validationStart).toBeGreaterThan(-1);
    expect(validationEnd).toBeGreaterThan(validationStart);
    const validationList = section.slice(validationStart, validationEnd);
    expect(validationList).toContain('"."');
    expect(validationList).toContain('""');
  });

  it("stops for an inventory.json that is not valid JSON or a schemaVersion that is not an integer >= 1, naming the re-run command and changing nothing", () => {
    expect(section).toContain("not valid JSON");
    expect(section).toContain("integer");
    expect(section).toContain("npx @monte3l/groundwork .");

    const idx = section.indexOf("not valid JSON");
    expect(idx).toBeGreaterThan(-1);
    expect(section.slice(idx, idx + 400)).toContain("change nothing");
  });

  it("says to change nothing in the same breath as the schemaVersion-higher-than-5 stop", () => {
    const idx = section.indexOf("higher than 6");
    expect(idx).toBeGreaterThan(-1);
    expect(section.slice(idx, idx + 400)).toContain("change nothing");
  });

  it("names invalid entry, missing file, hash mismatch, a stagedBaseline.files set mismatch, and a duplicate staged/path entry in the single stop list", () => {
    const bulletStart = section.indexOf("**Any invalid entry");
    const bulletEnd = section.indexOf(
      "What a passing check proves",
      bulletStart,
    );
    expect(bulletStart).toBeGreaterThan(-1);
    expect(bulletEnd).toBeGreaterThan(bulletStart);
    const bullet = section.slice(bulletStart, bulletEnd);

    expect(bullet).toContain("invalid entry");
    expect(bullet).toContain("missing file");
    expect(bullet).toContain("hash mismatch");
    expect(bullet).toContain("do not name the same set");
    expect(bullet).toContain("duplicate");
  });

  it("rejects a duplicate staged or path entry somewhere in the validation list", () => {
    expect(section).toContain("duplicate");
  });

  it("tells the agent to pass the file to the hash one-liner as a single quoted argument", () => {
    expect(section).toContain("single quoted argument");
  });

  it("says the schemaVersion-higher-than-5 stop names /plugin update, the re-run command, and the project-local reason /plugin update alone can't fix it", () => {
    const idx = section.indexOf("higher than 6");
    expect(idx).toBeGreaterThan(-1);
    // Widened from 650: the corrected local-copy advice (delete-first,
    // names both local-copy locations) lengthened this paragraph.
    const window = section.slice(idx, idx + 1100);
    expect(window).toContain("/plugin update");
    expect(window).toContain("project-local");
    expect(window).toContain(
      "neither `/plugin update` nor the CLI refreshes it",
    );
    expect(window).toContain(
      "`claude plugin marketplace add monte3l/m3l-plugins`",
    );
    expect(window).toContain("`claude plugin install groundwork@monte3l`");
    expect(window).toContain("`/groundwork:customize` instead");
  });

  it("names stagedBaseline missing, not an object, or files not an array in the single stop list bullet", () => {
    const bulletStart = section.indexOf(
      "**For a schema 5 or later inventory, a `stagedBaseline` that is missing",
    );
    const bulletEnd = section.indexOf(
      "What a passing check proves",
      bulletStart,
    );
    expect(bulletStart).toBeGreaterThan(-1);
    expect(bulletEnd).toBeGreaterThan(bulletStart);
    const bullet = section.slice(bulletStart, bulletEnd);

    expect(bullet).toContain("not an object");
    expect(bullet).toContain("not an array");
  });

  it("drops the impossible '(schema 5 or higher)' / 'schema 5 or higher.**' wording now that anything above 5 stops earlier, while the schema 1-4 templateRoot fallback rule still survives", () => {
    expect(section).not.toContain("(schema 5 or higher)");
    expect(section).not.toContain("schema 5 or higher.**");
    expect(text).toContain("schema 1-4");
    expect(text).toContain("inventory.templateRoot");
  });
});

describe("SKILL.md Step 0.1 -- native vs relative/POSIX path fields", () => {
  // Same heading-scoped slice as the "Step 0.1 section" describe block above
  // (a module-level `section` would leak the first describe's scope, so this
  // is recomputed locally per the test-author instructions).
  const sectionStart = text.indexOf("1. Look for");
  const sectionEnd = text.indexOf("2. **The deep read.**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.1 section markers ('1. Look for' / '2. **The deep read.**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  it("no longer makes the blanket claim that every path in the inventory uses `/` separators", () => {
    expect(section).not.toContain("All paths in the inventory use");
  });

  it("scopes the `/`-separator claim to the specific relative-path fields it actually holds, naming each within 400 chars of the scoped sentence", () => {
    const idx = section.indexOf(
      "These fields use `/` separators on every platform",
    );
    expect(idx).toBeGreaterThan(-1);

    const window = section.slice(idx, idx + 400);
    expect(window).toContain("`conflicts[].relPath`");
    expect(window).toContain("`packs[].fileConflicts[].relPath`");
    expect(window).toContain("`stagedBaseline.dir`");
    expect(window).toContain("`stagedBaseline.files[].path`");
    expect(window).toContain("`.staged`");
  });

  it("says templateRoot and targetDir are native paths, not `/`-separated", () => {
    expect(section).toContain("`templateRoot` and `targetDir`");
  });
});

describe("SKILL.md Round 1's approved-additions bullet", () => {
  it("still carries a short pointer back at Step 0.1 for the staged-copy install", () => {
    const additionsStart = text.indexOf("The **approved additions**");
    const additionsEnd = text.indexOf(
      "The **approved conflict resolutions**",
      additionsStart,
    );
    expect(additionsStart).toBeGreaterThan(-1);
    expect(additionsEnd).toBeGreaterThan(additionsStart);
    const bullet = text.slice(additionsStart, additionsEnd);
    expect(bullet).toContain("Step 0.1");
  });
});

describe("SKILL.md Step 0 -- verification runs before the deep read and before Confirm", () => {
  it("orders the verify block before '**The deep read.**' and before 'Confirm.'", () => {
    const verifyIndex = text.indexOf("verify the staged baseline now");
    const deepReadIndex = text.indexOf("**The deep read.**");
    const confirmIndex = text.indexOf("4. **Confirm.**");

    expect(verifyIndex).toBeGreaterThan(-1);
    expect(deepReadIndex).toBeGreaterThan(-1);
    expect(confirmIndex).toBeGreaterThan(-1);
    expect(verifyIndex).toBeLessThan(deepReadIndex);
    expect(verifyIndex).toBeLessThan(confirmIndex);
  });
});

describe("SKILL.md Step 0.1 -- the staged-baseline verify block is scoped to schema 5 only", () => {
  // Same heading-scoped slice as the "Step 0.1 section" describe block above
  // (a module-level `section` would leak the first describe's scope, so this
  // is recomputed locally per the test-author instructions).
  const sectionStart = text.indexOf("1. Look for");
  const sectionEnd = text.indexOf("2. **The deep read.**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.1 section markers ('1. Look for' / '2. **The deep read.**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  const headerPhrase = "For a schema 5 or later inventory";
  const fullHeaderSubstring =
    "**For a schema 5 or later inventory: verify the staged baseline now";
  const scopeSentence =
    "A schema 1-4 inventory has no `stagedBaseline`: skip this whole block";
  const stopBulletSubstring =
    "**For a schema 5 or later inventory, a `stagedBaseline` that is missing";

  function allIndicesOf(haystack: string, needle: string): number[] {
    const indices: number[] = [];
    let index = haystack.indexOf(needle);
    while (index !== -1) {
      indices.push(index);
      index = haystack.indexOf(needle, index + 1);
    }
    return indices;
  }

  it("states the verify block applies to a schema 5 inventory only, and names the schema 1-4 skip in the same breath", () => {
    expect(section).toContain(fullHeaderSubstring);
    expect(section).toContain(scopeSentence);
  });

  it("opens the single stop list bullet with the schema-5-only phrasing", () => {
    expect(section).toContain(stopBulletSubstring);
  });

  it("places the schema-5-only scope statement before the first `stagedBaseline.dir` mention and before the stop bullet's 'that is missing' text", () => {
    const headerIndex = section.indexOf(headerPhrase);
    const dirIndex = section.indexOf("`stagedBaseline.dir`");
    const stopBulletIndex = section.indexOf(stopBulletSubstring);
    const thatIsMissingIndex = section.indexOf("that is missing");

    expect(headerIndex).toBeGreaterThan(-1);
    expect(dirIndex).toBeGreaterThan(-1);
    expect(stopBulletIndex).toBeGreaterThan(-1);
    expect(thatIsMissingIndex).toBeGreaterThan(-1);

    expect(headerIndex).toBeLessThan(dirIndex);
    expect(headerIndex).toBeLessThan(stopBulletIndex);
    expect(headerIndex).toBeLessThan(thatIsMissingIndex);
  });

  it("keeps every stagedBaseline.files/dir/suffix mention and the 'missing, not an object' bullet wording after the schema-5-only scope statement", () => {
    const headerIndex = section.indexOf(headerPhrase);
    expect(headerIndex).toBeGreaterThan(-1);

    const needles = [
      "stagedBaseline.files",
      "stagedBaseline.dir",
      "stagedBaseline.suffix",
      "missing, not an object",
    ];
    for (const needle of needles) {
      const occurrences = allIndicesOf(section, needle);
      expect(occurrences.length).toBeGreaterThan(0);
      for (const occurrenceIndex of occurrences) {
        expect(occurrenceIndex).toBeGreaterThan(headerIndex);
      }
    }
  });

  it("still gives the schema 1-4 templateRoot fallback alongside the skip-this-block instruction", () => {
    expect(section).toContain("skip this whole block");
    expect(section).toContain("templateRoot");
  });
});

describe("SKILL.md Step 3 Round 1 -- schema-5 install condition wording", () => {
  const step3Start = text.indexOf("## Step 3");
  if (step3Start === -1) {
    throw new Error("'## Step 3' heading was not found in SKILL.md");
  }
  const step3Text = text.slice(step3Start);

  it("no longer gates the staged-copy install on the old '`schemaVersion` 5 or higher' wording", () => {
    expect(step3Text).not.toContain("`schemaVersion` 5 or higher");
  });

  it("states the schema-5 install condition with the new wording", () => {
    expect(step3Text).toContain(
      "For a schema 5 or later inventory, install them",
    );
  });
});

describe("SKILL.md Step 0.1 -- corrected local-copy advice for a schemaVersion higher than 6", () => {
  const higherThan5Index = text.indexOf("higher than 6");

  it("finds the 'higher than 6' paragraph", () => {
    expect(higherThan5Index).toBeGreaterThan(-1);
  });

  it("says a project-local copy in `.claude/skills/customize/` comes from a 1.x release, and to run the plugin's /groundwork:customize instead", () => {
    const window = text.slice(higherThan5Index, higherThan5Index + 1100);
    expect(window).toContain(
      "A project-local copy in `.claude/skills/customize/` comes from a 1.x release",
    );
    expect(window).toContain("`/plugin update`");
    expect(window).toContain("`/groundwork:customize` instead");
  });

  it("drops the incorrect claim that re-running the CLI refreshes the plugin's local copy", () => {
    const window = text.slice(higherThan5Index, higherThan5Index + 1100);
    expect(window).not.toContain("so the CLI refreshes its local copy");
  });

  it("warns that deleting the old copy in their own terminal discards any edits the project made to it", () => {
    const window = text.slice(higherThan5Index, higherThan5Index + 1100);
    expect(window).toContain(
      "delete the old copy in their own terminal, which discards any edits the project made to it",
    );
  });
});

describe("SKILL.md Step 0.4(c) Confirm -- prototype-key check before offering a staged pack", () => {
  // Heading-scoped the same way as the other Step-0 describe blocks above:
  // from the "4. **Confirm.**" item down to the next numbered item, "5.
  // **Record the confirmed decisions**".
  const sectionStart = text.indexOf("4. **Confirm.**");
  const sectionEnd = text.indexOf("5. **Record the confirmed decisions**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.4 Confirm section markers ('4. **Confirm.**' / '5. **Record the confirmed decisions**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  it("tells the agent to check each staged pack.json.staged for a prototype-sensitive wiring key before offering it", () => {
    expect(section).toContain(
      "Before offering any pack, check each staged `.groundwork/packs/<name>/pack.json.staged`",
    );
  });

  it("says the pack.json.staged bytes checked here are the ones Step 0.1 already read, hash-checked when a command could run, not a fresh read", () => {
    const idx = section.indexOf("`.groundwork/packs/<name>/pack.json.staged`");
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(idx, idx + 200);
    expect(window).toContain("Step 0.1");
    expect(window).toContain("hash-checked when a command could run");
  });

  it("names __proto__, constructor and prototype, and the three wiring fields to check, in document order after the check text", () => {
    const needles = [
      "Before offering any pack, check each staged `.groundwork/packs/<name>/pack.json.staged`",
      "__proto__",
      "constructor",
      "prototype",
      "wiring.settings",
      "wiring.settingsTopLevel",
      "wiring.packageScripts",
      "stop",
      "delete `.groundwork/`",
      "re-run the CLI",
      "Change nothing.",
    ];

    let previousIndex = -1;
    for (const needle of needles) {
      const index = section.indexOf(needle, previousIndex + 1);
      expect(
        index,
        `expected "${needle}" to appear after index ${String(previousIndex)} in the Step 0.4 Confirm section`,
      ).toBeGreaterThan(previousIndex);
      previousIndex = index;
    }
  });

  it("places the 'Change nothing.' stop sentence after the prototype mention and still inside the Step 0.4 Confirm section", () => {
    const prototypeIndex = section.indexOf("prototype");
    const changeNothingIndex = section.indexOf("Change nothing.");

    expect(prototypeIndex).toBeGreaterThan(-1);
    expect(changeNothingIndex).toBeGreaterThan(-1);
    expect(changeNothingIndex).toBeGreaterThan(prototypeIndex);
    // The section slice already ends at "5. **Record the confirmed
    // decisions**", so finding it inside `section` at all proves it is
    // before that boundary.
    expect(changeNothingIndex).toBeLessThan(section.length);
  });
});

describe("SKILL.md Round 1's approved-packs bullet -- prototype-key check before the hand merge", () => {
  // The install procedure now lives in pack-install.md (read in full by
  // step-3-round-1.md), so the slice is that whole file, flattened.
  const section = packInstallFlat;

  it("tells the agent to repeat the Step 0.4(c) prototype-key check before merging any staged pack.json.staged wiring", () => {
    expect(section).toContain(
      "Before merging any staged `pack.json.staged` wiring, repeat the prototype-key check from Step 0.4(c)",
    );
  });

  it("puts the repeated prototype-key check before the hand-translation instruction it guards", () => {
    const checkIndex = section.indexOf(
      "Before merging any staged `pack.json.staged` wiring, repeat the prototype-key check from Step 0.4(c)",
    );
    // Matched without a leading "then" -- the wiring-translation sentence is
    // now its own shared sentence for both schemas (see the describe block
    // below), not a clause tacked onto the schema 1-4 bullet with "then".
    const handTranslateIndex = section.indexOf(
      "translate `pack.json`'s `wiring` by hand",
    );

    expect(checkIndex).toBeGreaterThan(-1);
    expect(handTranslateIndex).toBeGreaterThan(-1);
    expect(checkIndex).toBeLessThan(handTranslateIndex);
  });

  it("names __proto__, constructor, prototype and 'change nothing' in the repeated check", () => {
    expect(section).toContain("__proto__");
    expect(section).toContain("constructor");
    expect(section).toContain("prototype");
    expect(section).toContain("change nothing");
  });
});

describe("SKILL.md -- the Step 0.4(c) prototype-key check text is not duplicated", () => {
  it("states 'Before offering any pack, check each staged' exactly once in the whole file", () => {
    const needle = "Before offering any pack, check each staged";
    const occurrences = text.split(needle).length - 1;
    expect(occurrences).toBe(1);
  });
});

/*
 * The CLI now stages packs the same inert way it stages the baseline
 * (`pack-stage.ts`): `.groundwork/packs/<name>/pack.json.staged` and
 * `.groundwork/packs/<name>/files/<path>.staged`, recorded in
 * `inventory.stagedPacks` (schema 5, additive -- `packages/cli/src/inventory.ts`).
 * The tests below pin the SKILL.md contract for verifying and installing
 * from that staged copy, mirroring the staged-baseline contract already
 * pinned above. Same heading-scoped-slice discipline as the rest of this
 * file: a shared helper recomputes the Step 0.1 slice per describe block
 * rather than sharing a module-level binding.
 */
function step01Section(): string {
  const sectionStart = text.indexOf("1. Look for");
  const sectionEnd = text.indexOf("2. **The deep read.**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.1 section markers ('1. Look for' / '2. **The deep read.**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  return text.slice(sectionStart, sectionEnd);
}

describe("SKILL.md Step 0.1 schema table -- row 5 documents stagedPacks", () => {
  it("mentions stagedPacks in the schemaVersion 5 table row", () => {
    const rowIndex = text.indexOf("| 5 |");
    expect(rowIndex).toBeGreaterThan(-1);
    const rowEnd = text.indexOf("| 6 ", rowIndex);
    expect(rowEnd).toBeGreaterThan(rowIndex);
    const row = text.slice(rowIndex, rowEnd);
    expect(row).toContain("stagedPacks");
  });
});

describe("SKILL.md Step 0.1 -- staged packs verification (schema 5)", () => {
  const section = step01Section();
  const headerPhrase = "For a schema 5 or later inventory";

  it("places the stagedPacks verification after the schema-5-only scope statement", () => {
    const headerIndex = section.indexOf(headerPhrase);
    const dirIndex = section.indexOf("`.groundwork/packs/<name>`");
    expect(headerIndex).toBeGreaterThan(-1);
    expect(dirIndex).toBeGreaterThan(-1);
    expect(headerIndex).toBeLessThan(dirIndex);
  });

  it("requires each stagedPacks entry's dir/suffix to equal the documented literals, built from the entry's own name, taken from the skill not the inventory", () => {
    expect(section).toContain("`.groundwork/packs/<name>`");
    expect(section).toContain("own `name`");
    expect(section).toContain("not from the inventory");
  });

  it("requires name to be a single path segment: not empty, not '.' or '..', and free of a slash, backslash or colon", () => {
    expect(section).toContain("single path segment");
    expect(section).toContain("not empty, not `.` or `..`");
  });

  it("requires manifest.path and manifest.staged to equal the documented literals exactly", () => {
    expect(section).toContain("manifest.path` must equal `pack.json`");
    expect(section).toContain("manifest.staged` must equal `pack.json.staged`");
  });

  it("requires every pack file's staged name to equal path + '.staged', applying the same path validation as the staged baseline's own files", () => {
    const occurrences = (section.match(/staged === path \+ "\.staged"/g) ?? [])
      .length;
    // One occurrence for stagedBaseline.files (already asserted above),
    // a second for stagedPacks' own files -- proves a new instance was
    // added for packs rather than only reusing the baseline's.
    expect(occurrences).toBeGreaterThanOrEqual(2);
  });

  it("rejects a duplicate pack name among stagedPacks entries, and a duplicate path/staged within one pack's files", () => {
    expect(section).toContain("duplicate pack `name`");
    const stagedDuplicateOccurrences = (
      section.match(/duplicate `staged`/g) ?? []
    ).length;
    // One occurrence from the staged-baseline rule, a second from the
    // staged-packs rule.
    expect(stagedDuplicateOccurrences).toBeGreaterThanOrEqual(2);
  });

  it("reads the staged manifest and files once each, applying the SHA-256 check above rather than restating the node -e command", () => {
    expect(section).toContain("<dir>/pack.json.staged");
    expect(section).toContain("<dir>/files/<staged>");
    expect(section).toContain("the SHA-256 check above");
  });

  it("states the node -e one-liner exactly once in the whole file (the packs check reuses it rather than repeating it)", () => {
    const needle = "node -e 'process.stdout.write";
    const occurrences = text.split(needle).length - 1;
    expect(occurrences).toBe(1);
  });

  it("requires the set of pack names in inventory.packs to equal stagedPacks, and fileConflicts[].relPath to equal files[].path per pack", () => {
    expect(section).toContain("`inventory.packs`");
    expect(section).toContain("`inventory.stagedPacks`");
    expect(section).toContain("`fileConflicts[].relPath`");
    expect(section).toContain("`files[].path`");
  });

  it("keeps the verified bytes for Round 1's install and for the prototype-key check, instead of reading twice", () => {
    const idx = section.indexOf("the SHA-256 check above");
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(idx, idx + 400);
    expect(window).toContain("Round 1");
    expect(window).toContain("prototype-key check");
  });

  it("says the bytes kept for the staged packs are the ones Step 0.1 read, hash-checked only when a command could run", () => {
    expect(section).toContain(
      "Keep the bytes Step 0.1 read (hash-checked when a command could run)",
    );
  });
});

describe("SKILL.md Step 0.1 -- the single stop list also covers staged packs", () => {
  const section = step01Section();

  it("still describes exactly one 'single stop list' in the whole file", () => {
    const occurrences = text.split("single stop list").length - 1;
    expect(occurrences).toBe(1);
  });

  it("names a missing or non-array stagedPacks as stopping the run for schema 5, in the same stop-list description", () => {
    const idx = section.indexOf("so does a `stagedPacks` that is");
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(idx, idx + 80);
    expect(window).toContain("missing or not an array");
  });

  it("extends the fixed user message to mention both staged directories and the re-run command", () => {
    const idx = section.indexOf(
      "is incomplete or does not match `.groundwork/inventory.json`",
    );
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(Math.max(0, idx - 200), idx + 400);
    expect(window).toContain(".groundwork/baseline/");
    expect(window).toContain(".groundwork/packs/");
    expect(window).toContain("npx @monte3l/groundwork .");
  });

  it("scopes the never-fall-back-to-templateRoot rule to a schema 5 or later inventory, packs included, dropping the old unscoped wording", () => {
    const idx = section.indexOf("Never fall back to");
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(idx, idx + 200);
    expect(window).toContain(
      "for a schema 5 or later inventory, packs included",
    );
    expect(section).not.toContain("for packs either:");
  });
});

describe("SKILL.md Step 0.1 -- the staged-packs verify block stays scoped to schema 5, same as the staged baseline", () => {
  const section = step01Section();

  it("keeps the schema 1-4 skip statement for the whole block (stagedPacks included, no separate 1-4 handling)", () => {
    expect(section).toContain(
      "A schema 1-4 inventory has no `stagedBaseline`: skip this whole block",
    );
  });
});

describe("SKILL.md Round 1's approved-packs bullet -- installs from the staged, verified, token-substituted copy", () => {
  // The install procedure now lives in pack-install.md (read in full by
  // step-3-round-1.md), so the slice is that whole file, flattened.
  const section = packInstallFlat;

  it("installs each file from the staged, suffixed path", () => {
    expect(section).toContain("`.groundwork/packs/<name>/files/<path>.staged`");
  });

  it("writes to the project at path with the .staged suffix stripped, never to the staged name", () => {
    expect(section).toContain("the `.staged` suffix stripped");
    expect(section).toContain("never to the staged name");
  });

  // Round 1's approved-packs bullet needs the same rewording the Step 0.1
  // pack bullet and the Step 0.4(c) check already received (a staged pack's
  // files are hash-checked only when a command-running tool is available,
  // per the no-shell fallback a few sections up) -- not yet applied here.
  // This is deliberately RED: the SKILL.md Round 1 wording change hasn't
  // landed yet.
  it("applies token substitution to the bytes Step 0.1 read (hash-checked when a command could run) as it copies, not the old 'verified bytes' wording", () => {
    expect(section).toContain("`__KEY__`");
    expect(section).toContain(
      "using the bytes Step 0.1 read (hash-checked when a command could run)",
    );
    expect(section).not.toContain("using the verified bytes");
  });

  it("tells the agent to strip the .staged suffix for the manual-install pointer too (a non-adopt-capable pack, e.g. publishing)", () => {
    const pointerIdx = section.indexOf("point at `.groundwork/packs/<name>/`");
    expect(pointerIdx).toBeGreaterThan(-1);
    const window = section.slice(pointerIdx, pointerIdx + 250);
    expect(window).toContain("strip");
    expect(window).toContain("`.staged`");
  });

  it("mentions __KEY__ token substitution within 400 chars of the manual-install pointer's strip-the-.staged-suffix instruction", () => {
    const idx = section.indexOf("strip the `.staged` suffix");
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(idx, idx + 400);
    expect(window).toContain("`__KEY__`");
  });
});

describe("SKILL.md Step 0.4(c) Confirm -- schema 1-4 branch reads the unsuffixed pack.json", () => {
  // Same heading-scoped slice as the other Step 0.4(c) describe block above.
  const sectionStart = text.indexOf("4. **Confirm.**");
  const sectionEnd = text.indexOf("5. **Record the confirmed decisions**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.4 Confirm section markers ('4. **Confirm.**' / '5. **Record the confirmed decisions**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  it("still keeps the schema 5 clause checking the staged pack.json.staged", () => {
    expect(section).toContain(
      "Before offering any pack, check each staged `.groundwork/packs/<name>/pack.json.staged`",
    );
  });

  it("names a schema 1-4 clause naming the unsuffixed pack.json and that it is not hash-verified", () => {
    expect(section).toContain("schema 1-4");
    expect(section).toContain("`.groundwork/packs/<name>/pack.json`");
    expect(section).toContain("not hash-verified");
  });

  it("says the prototype-key check still applies to the unsuffixed pack.json for a schema 1-4 inventory", () => {
    const idx = section.indexOf("`.groundwork/packs/<name>/pack.json`");
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(Math.max(0, idx - 250), idx + 250);
    expect(window).toContain("prototype-key check");
  });
});

describe("SKILL.md Round 1's approved-packs bullet -- schema 1-4 branch reads the unsuffixed files", () => {
  // The install procedure now lives in pack-install.md (read in full by
  // step-3-round-1.md), so the slice is that whole file, flattened.
  const section = packInstallFlat;

  it("still keeps the schema 5 clause installing from files/<path>.staged", () => {
    expect(section).toContain("`.groundwork/packs/<name>/files/<path>.staged`");
  });

  it("names a schema 1-4 clause naming the unsuffixed files/<path>, with no .staged suffix, where token substitution still applies", () => {
    expect(section).toContain("schema 1-4");
    expect(section).toContain("`.groundwork/packs/<name>/files/<path>`");
    expect(section).toContain("no `.staged` suffix");
    expect(section).toContain("token substitution still applies");
  });
});

describe("SKILL.md Step 0.1 schema table -- row 5's 'If absent' cell covers packs too", () => {
  it("mentions the unsuffixed copy packs read for a schema 1-4 inventory, within the rows 1-5 table region", () => {
    const tableStart = text.indexOf("| `schemaVersion` | Adds");
    // Bound at row 6 so the region is rows 1-5 only, not row 6's cells.
    const tableEnd = text.indexOf("| 6 ", tableStart);
    expect(tableStart).toBeGreaterThan(-1);
    expect(tableEnd).toBeGreaterThan(tableStart);
    const region = text.slice(tableStart, tableEnd);
    expect(region).toContain("unsuffixed");
  });
});

describe("SKILL.md Step 0.1 -- no-shell-tool fallback for the staged-baseline hash check", () => {
  // Same heading-scoped slice as the other Step 0.1 describe blocks above (a
  // module-level `section` would leak scope across describe blocks, so this
  // is recomputed locally per the test-author instructions).
  const sectionStart = text.indexOf("1. Look for");
  const sectionEnd = text.indexOf("2. **The deep read.**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.1 section markers ('1. Look for' / '2. **The deep read.**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  const keepBytesIndex = section.indexOf("Keep those same bytes");
  const noShellIndex = section.indexOf("No shell tool available.");
  const emptyFilesIndex = section.indexOf("An empty `files` list");
  if (
    noShellIndex === -1 ||
    emptyFilesIndex === -1 ||
    emptyFilesIndex <= noShellIndex
  ) {
    throw new Error(
      "No-shell bullet markers ('No shell tool available.' / 'An empty `files` list') were not both found in the Step 0.1 section -- update these markers if the heading text changed",
    );
  }
  // The no-shell bullet proper: from its own heading through to (but not
  // including) the next bullet, "An empty `files` list".
  const bullet = section.slice(noShellIndex, emptyFilesIndex);

  it("adds a 'No shell tool available.' bullet after the node -e / 'Keep those same bytes' bullet and before the 'An empty files list' bullet", () => {
    expect(keepBytesIndex).toBeGreaterThan(-1);
    expect(emptyFilesIndex).toBeGreaterThan(-1);
    expect(noShellIndex).toBeGreaterThan(keepBytesIndex);
    expect(noShellIndex).toBeLessThan(emptyFilesIndex);
  });

  it("says the with-shell path still applies as documented above when a command-running tool is available", () => {
    expect(section).toContain(
      "If a Bash or other command-running tool is available, compute the hash as above.",
    );
  });

  it("tells the agent not to work around a missing command-running tool", () => {
    expect(section).toContain(
      "If you cannot run a command, do not work around it",
    );
  });

  it.each([
    "write no scratch script",
    "make no `Write` or `Edit` outside `.groundwork/`",
    "dispatch no subagent",
    "search for a command tool at most once",
  ])("forbids the workaround: %s", (forbidden) => {
    expect(section).toContain(forbidden);
  });

  it("limits the skip to the SHA-256 comparison and still requires the structural checks with file tools", () => {
    expect(section).toContain("Skip only the SHA-256 comparison");
    expect(section).toContain("(`Read`, `Glob`, `Grep`)");
  });

  it("says to spend no further turns on verification before moving to the deep read", () => {
    expect(section).toContain("spend no further turns on verification");
  });

  it("describes the Glob-pattern *.staged check that treats a short or truncated result as undetermined rather than a stop, scoped to the no-shell bullet", () => {
    expect(bullet).toContain(
      "the `Glob` pattern `.groundwork/baseline/**/*.staged`",
    );
    expect(bullet).toContain(
      "shorter than `stagedBaseline.files.length`, or that looks truncated, is undetermined",
    );
    expect(bullet).toContain("report it in the Step 0.4 summary and continue");
    expect(bullet).toContain(
      "only an extra `*.staged` file, one whose path is not in `stagedBaseline.files`, stops the run",
    );
    expect(bullet).toContain("partial no-shell substitute");
  });

  it("tells the user the SHA-256 check was skipped, what a passing check would have proven, and which structural checks were verified instead, at the top of the Step 0.4 summary with continue-or-stop asked in the same confirmation", () => {
    expect(bullet).toContain("your first message to the user");
    expect(bullet).toContain("the Step 0.4 summary");
    expect(bullet).toContain("continue or stop");
    expect(bullet).toContain(
      "the SHA-256 check was skipped because no command could be run",
    );
    expect(bullet).toContain(
      "is complete and matches the inventory, not that the files are untampered",
    );
    expect(bullet).toContain("which structural checks you did verify instead");
  });

  it("names what a passing check cannot prove as 'not tamper-resistance', scoped to the no-shell bullet", () => {
    expect(bullet).toContain("not tamper-resistance");
  });

  it("says to record the skip in the adoption report when the findings are written back in Step 0.3", () => {
    expect(bullet).toContain(
      "record the skip in `.groundwork/adoption-report.md` when you write the findings back in Step 0.3",
    );
  });

  it("still stops on a structural failure, including an extra staged file, even when the hash check itself is skipped", () => {
    expect(bullet).toContain(
      "A structural failure, including an extra staged file, still stops",
    );
  });

  it("names an extra staged file not in stagedBaseline.files, tags it '(no-shell path)', and extends the same clause to a pack's own files and a pack's manifest, in the single stop list", () => {
    const stopListStart = section.indexOf(
      "**For a schema 5 or later inventory, a `stagedBaseline` that is missing",
    );
    const stopListEnd = section.indexOf(
      "This is the single stop list for the staged baseline and the staged packs.",
    );
    expect(stopListStart).toBeGreaterThan(-1);
    expect(stopListEnd).toBeGreaterThan(stopListStart);
    const stopList = section.slice(stopListStart, stopListEnd);
    expect(stopList).toContain(
      "an extra `*.staged` file not named in `stagedBaseline.files`",
    );
    expect(stopList).toContain("(no-shell path)");
    expect(stopList).toContain("a pack's `files` or a pack's manifest");
  });

  it("keeps the stop-list's pack's-manifest clause consistent with the no-shell rule naming 'neither a listed manifest nor a listed file'", () => {
    // Deliberately different boundaries from the stop-list slice above (hub
    // instruction): starts mid-sentence at the `stagedBaseline` clause and
    // extends past the stop-list's own closing line through to "What a
    // passing check proves", so this covers the full bullet the stop list
    // lives inside, not just the single stop-list sentence.
    const stopListBulletStart = section.indexOf(
      "a `stagedBaseline` that is missing",
    );
    const stopListBulletEnd = section.indexOf("What a passing check proves");
    expect(stopListBulletStart).toBeGreaterThan(-1);
    expect(stopListBulletEnd).toBeGreaterThan(stopListBulletStart);
    const stopListBullet = section.slice(
      stopListBulletStart,
      stopListBulletEnd,
    );
    expect(stopListBullet).toContain(" a pack's manifest");
    expect(bullet).toContain("neither a listed manifest nor a listed file");
  });

  it("adds a (d) item to Step 0.4's single confirmation asking whether to continue or stop when the no-shell bullet applied", () => {
    const step04Start = text.indexOf("4. **Confirm.**");
    const step04End = text.indexOf("5. **Record the confirmed decisions**");
    expect(step04Start).toBeGreaterThan(-1);
    expect(step04End).toBeGreaterThan(step04Start);
    const step04 = text.slice(step04Start, step04End);
    expect(step04).toContain("(d) if the no-shell bullet applied");
    expect(step04).toContain(
      "which checks ran instead and any undetermined result",
    );
    expect(step04).toContain("ask whether to continue or stop");
  });

  it("carries the no-shell skip note into the rewritten adoption report when Step 0.3 writes the findings back", () => {
    const step03Start = text.indexOf("3. **Write the findings back**");
    const step03End = text.indexOf("4. **Confirm.**");
    expect(step03Start).toBeGreaterThan(-1);
    expect(step03End).toBeGreaterThan(step03Start);
    const step03 = text.slice(step03Start, step03End);
    expect(step03).toContain(
      "If the no-shell bullet in step 1 applied, carry its skip note into the rewritten report",
    );
    expect(step03).toContain("this step replaces the report's sections");
  });

  it("keeps the with-shell path's node -e one-liner, 'Keep those same bytes', and 'single quoted argument' wording unchanged", () => {
    expect(section).toContain("node -e");
    expect(section).toContain("Keep those same bytes");
    expect(section).toContain("single quoted argument");
  });

  it("states the no-shell clause exactly once in the whole file", () => {
    const needle = "No shell tool available.";
    const occurrences = text.split(needle).length - 1;
    expect(occurrences).toBe(1);
  });
});

describe("SKILL.md Round 1's approved-packs bullet -- the wiring translation is one shared sentence for both schemas", () => {
  // The install procedure now lives in pack-install.md (read in full by
  // step-3-round-1.md), so the slice is that whole file, flattened.
  const section = packInstallFlat;

  const forEitherSchemaPhrase = "for either schema";
  const translatePhrase = "translate `pack.json`'s `wiring` by hand";
  const sharedSentencePhrase = `Then, ${forEitherSchemaPhrase}, ${translatePhrase}`;

  it("contains the shared wiring-translation sentence, starting 'Then, for either schema, translate `pack.json`'s `wiring` by hand', as its own sentence rather than a clause tacked onto one schema's bullet", () => {
    expect(section).toContain(sharedSentencePhrase);
  });

  it("places 'for either schema' before the translate phrase", () => {
    const forEitherIndex = section.indexOf(forEitherSchemaPhrase);
    const translateIndex = section.indexOf(translatePhrase);

    expect(forEitherIndex).toBeGreaterThan(-1);
    expect(translateIndex).toBeGreaterThan(-1);
    expect(forEitherIndex).toBeLessThan(translateIndex);
  });

  it("names pack.json.staged as the schema 5 source and the unsuffixed pack.json as the schema 1-4 source within 300 chars after 'for either schema'", () => {
    const idx = section.indexOf(forEitherSchemaPhrase);
    expect(idx).toBeGreaterThan(-1);
    const window = section.slice(idx, idx + 300);
    expect(window).toContain("`pack.json.staged`");
    expect(window).toContain("schema 1-4");
  });
});

describe("SKILL.md Step 0.1 -- no-shell pack Glob widens to cover every pack at once", () => {
  // Same no-shell-bullet slice as the "no-shell-tool fallback" describe block
  // above (a module-level `bullet` would leak scope across describe blocks,
  // so this is recomputed locally per the test-author instructions).
  const sectionStart = text.indexOf("1. Look for");
  const sectionEnd = text.indexOf("2. **The deep read.**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.1 section markers ('1. Look for' / '2. **The deep read.**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  const noShellIndex = section.indexOf("No shell tool available.");
  const emptyFilesIndex = section.indexOf("An empty `files` list");
  if (
    noShellIndex === -1 ||
    emptyFilesIndex === -1 ||
    emptyFilesIndex <= noShellIndex
  ) {
    throw new Error(
      "No-shell bullet markers ('No shell tool available.' / 'An empty `files` list') were not both found in the Step 0.1 section -- update these markers if the heading text changed",
    );
  }
  const bullet = section.slice(noShellIndex, emptyFilesIndex);

  it("lists each pack's staged files with the widened Glob pattern `.groundwork/packs/**/*.staged`", () => {
    expect(bullet).toContain("`.groundwork/packs/**/*.staged`");
  });

  it("drops the old per-pack Glob pattern `.groundwork/packs/*/files/**/*.staged`", () => {
    expect(bullet).not.toContain("`.groundwork/packs/*/files/**/*.staged`");
  });

  it("states the extra-file rule as a single contiguous phrase naming any depth under .groundwork/packs/", () => {
    expect(bullet).toContain(
      "an extra `*.staged` file at any depth under `.groundwork/packs/` that is neither a listed manifest nor a listed file stops the run",
    );
  });

  it("keeps the #111 baseline Glob pattern and its undetermined-result wording unchanged", () => {
    expect(bullet).toContain(
      "the `Glob` pattern `.groundwork/baseline/**/*.staged`",
    );
    expect(bullet).toContain(
      "shorter than `stagedBaseline.files.length`, or that looks truncated, is undetermined",
    );
  });
});

describe("SKILL.md Step 0.1 -- the `/`-separator list also names the staged-pack fields", () => {
  // Same heading-scoped slice as the "Step 0.1 section" describe block above.
  const sectionStart = text.indexOf("1. Look for");
  const sectionEnd = text.indexOf("2. **The deep read.**");
  if (sectionStart === -1 || sectionEnd === -1 || sectionEnd <= sectionStart) {
    throw new Error(
      "Step 0.1 section markers ('1. Look for' / '2. **The deep read.**') were not both found in SKILL.md -- update these markers if the heading text changed",
    );
  }
  const section = text.slice(sectionStart, sectionEnd);

  it("still names the baseline fields within 400 chars of the scoped sentence (unchanged)", () => {
    const idx = section.indexOf(
      "These fields use `/` separators on every platform",
    );
    expect(idx).toBeGreaterThan(-1);

    const window = section.slice(idx, idx + 400);
    expect(window).toContain("`conflicts[].relPath`");
    expect(window).toContain("`packs[].fileConflicts[].relPath`");
    expect(window).toContain("`stagedBaseline.dir`");
    expect(window).toContain("`stagedBaseline.files[].path`");
    expect(window).toContain("`.staged`");
  });

  it("also names stagedPacks[].dir, stagedPacks[].files[].path and stagedPacks[].files[].staged within 700 chars of the scoped sentence", () => {
    const idx = section.indexOf(
      "These fields use `/` separators on every platform",
    );
    expect(idx).toBeGreaterThan(-1);

    const window = section.slice(idx, idx + 700);
    expect(window).toContain("`stagedPacks[].dir`");
    expect(window).toContain("`stagedPacks[].files[].path`");
    expect(window).toContain("`stagedPacks[].files[].staged`");
  });
});

const step0Raw = readFileSync(
  join(here, "..", "skills", "customize", "step-0-reconcile.md"),
  "utf8",
);
const skillText = readFileSync(skillPath, "utf8").replace(/\s+/g, " ");
const reportSource = readFileSync(
  join(here, "..", "..", "cli", "src", "report.ts"),
  "utf8",
);

describe("Step 0.3 -- every report.ts section heading is in the write-back table", () => {
  const start = step0Raw.indexOf("3. **Write the findings back**");
  const end = step0Raw.indexOf("4. **Confirm.**");
  const table = step0Raw.slice(start, end).replace(/\s+/g, " ");
  const headings = [
    ...new Set(
      [...reportSource.matchAll(/"(## [^#"\n][^"\n]*)"/g)].map((m) => m[1]),
    ),
  ];

  it("finds the Step 0.3 slice and a plausible heading set in report.ts", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(headings).toContain("## Codebase shape");
    expect(headings).toContain("## Next step");
  });

  it.each(headings)("lists %s", (heading) => {
    expect(table).toContain(heading);
  });
});

const step0Flat = step0Raw.replace(/\s+/g, " ");
const step3Flat = readFileSync(
  join(here, "..", "skills", "customize", "step-3-round-1.md"),
  "utf8",
).replace(/\s+/g, " ");
const step7Section = skillText.slice(skillText.indexOf("## Step 7"));
const step01Slice = step0Flat.slice(
  step0Flat.indexOf("1. Look for `.groundwork/inventory.json`."),
  step0Flat.indexOf("2. **The deep read.**"),
);

describe("Step 7 -- customization-report.md", () => {
  it("names the file, scoped to adopt mode only, within 300 chars in Step 7", () => {
    const idx = step7Section.indexOf("customization-report.md");
    expect(idx).toBeGreaterThan(-1);
    const window = step7Section.slice(
      Math.max(0, idx - 300),
      idx + "customization-report.md".length + 300,
    );
    expect(window).toContain("adopt mode only");
  });

  it.each([".groundwork/*", "!.groundwork/adoption-report.md"])(
    "tells the user about the gitignore convention (%s) in Step 7",
    (phrase) => {
      expect(step7Section).toContain(phrase);
    },
  );
});

describe("Step 0.4/0.5 -- decisions file shape and resume rule", () => {
  const decisionsSlice = step0Flat.slice(
    step0Flat.indexOf("5. **Record the confirmed decisions**"),
  );

  it("finds the decisions slice", () => {
    expect(decisionsSlice.length).toBeGreaterThan(0);
    expect(step0Flat).toContain("5. **Record the confirmed decisions**");
  });

  it.each([
    "progress",
    "lastCompletedStep",
    "agentsKept",
    "decidedAt",
    '"dismissed"',
    "round1",
    "dropped",
    "round2",
    "deferred",
    "never re-ask",
  ])("documents %s", (phrase) => {
    expect(decisionsSlice).toContain(phrase);
  });
});

describe("Step 0.1 -- missing .groundwork guard", () => {
  it("finds the Step 0.1 slice", () => {
    expect(step01Slice.length).toBeGreaterThan(0);
  });

  it("documents the git rev-list -n1 HEAD check", () => {
    expect(step01Slice).toContain("git rev-list -n1 HEAD");
  });

  it("distinguishes a clone of an adopted project via git ls-files .groundwork, not an interrupted CLI re-run", () => {
    expect(step01Slice).toContain("git ls-files .groundwork");
    expect(step01Slice).toContain("clone of an adopted project");
    expect(step01Slice).not.toContain("interrupted CLI re-run took");
  });
});

describe("Step 3 -- retargeting rule", () => {
  it.each(["mechanically retargeted", "Needs a human read", "not exercised"])(
    "contains %s in step-3-round-1.md",
    (phrase) => {
      expect(step3Flat).toContain(phrase);
    },
  );
});

describe("pack-install.md -- the staged-pack install procedure moved out of step-3-round-1.md", () => {
  const step3Raw = readFileSync(
    join(here, "..", "skills", "customize", "step-3-round-1.md"),
    "utf8",
  );

  it("exists beside SKILL.md", () => {
    expect(existsSync(packInstallPath)).toBe(true);
  });

  it("is linked from step-3-round-1.md as a same-directory relative link, with an instruction to read it in full", () => {
    expect(step3Raw).toContain("(pack-install.md)");
    expect(step3Flat).toMatch(
      /read(ing)? and follow(ing)? \[`pack-install\.md`\]/,
    );
    expect(step3Flat).toContain("in full");
  });

  it("keeps the approved-packs lead-in and the recommendPacks comparison paragraph in step-3-round-1.md", () => {
    expect(step3Flat).toContain("The **approved packs**");
    expect(step3Flat).toContain("`recommendPacks(answers)`");
    expect(step3Flat).toContain(
      'mirroring Step 4\'s "the one exception" rule for guidance findings.',
    );
  });

  it("no longer carries the moved procedure in step-3-round-1.md", () => {
    for (const moved of [
      "Before installing, check the pack's own `modes`",
      "Before merging any staged `pack.json.staged` wiring",
      "translate `pack.json`'s `wiring` by hand",
      "the gate was not wired",
    ]) {
      expect(step3Flat).not.toContain(moved);
    }
  });

  it("does not repeat the comparison paragraph in pack-install.md", () => {
    expect(packInstallFlat).not.toContain("`recommendPacks(answers)`");
  });

  // Each phrase pins one sentence of the moved text: deleting that sentence
  // from pack-install.md fails the matching row.
  it.each([
    [
      "modes check: a pack without adopt is never auto-installed",
      "Before installing, check the pack's own `modes`: a pack whose `modes` doesn't include `\"adopt\"`",
    ],
    [
      "modes check: publishing and licensing named as manual installs",
      "is never auto-installed here even if staged and approved; instead, state in Step 7 that it needs a manual install",
    ],
    [
      "prototype-key check before merging wiring",
      "if a key of `wiring.settings`, `wiring.settingsTopLevel` or `wiring.packageScripts` is `__proto__`, `constructor` or `prototype`, stop the same way and change nothing",
    ],
    [
      ".staged strip and __KEY__ replacement on install",
      "(the `.staged` suffix stripped, never to the staged name), filling in the `__KEY__` tokens with the project's real values as you copy",
    ],
    [
      "per-file conflict decisions respected on install",
      "respecting any approved per-file conflict decision the same way the baseline's own additions are applied",
    ],
    [
      "schema 1-4 fallback reads unsuffixed files",
      "For a schema 1-4 inventory, install each file from the unsuffixed `.groundwork/packs/<name>/files/<path>` instead",
    ],
    [
      "settingsTopLevel is planted only when the key is absent",
      "is a set of top-level keys (e.g. `statusLine`) planted whole, and only when the project doesn't already define that key",
    ],
    [
      "statusline collision is never a reason to fail the pack install",
      "a `statusLine` collision is never a reason to fail the whole pack install: skip that key and the two scripts that render it (`statusline.mjs`, `statusline-layout.mjs`)",
    ],
    [
      "statusline collision still installs the subagent-rows plugin",
      "install only the `subagent-rows` plugin under `.claude/skills/subagent-rows/`",
    ],
    [
      "a leftover subagentStatusLine key is kept untouched and never removed unasked",
      "A project that still carries a `subagentStatusLine` key keeps it untouched",
    ],
    [
      "verifySteps becomes a step in the project's real gate runner",
      "`wiring.verifySteps` becomes a step in whatever this project's real gate runner is",
    ],
    [
      "no gate runner: state the gate was not wired, never invent one",
      "state plainly in Step 7 that the gate was not wired, rather than inventing a runner the project never asked for.",
    ],
  ])("pack-install.md keeps the invariant: %s", (_label, phrase) => {
    expect(packInstallFlat).toContain(phrase);
  });

  // Slice 5 DELIBERATELY re-points the slice-4 "pack-install.md ends with the
  // verifySteps 'gate was not wired' sentence" assertion: the file now ends
  // with the "Record the pack" ledger step. The verifySteps sentence itself
  // is still pinned by the invariants table above; here we pin that it is
  // still intact, still precedes the ledger step, and that the ledger step is
  // the tail (nothing of the comparison paragraph trails it).
  it("ends with the 'Record the pack' ledger step, which follows the verifySteps 'gate was not wired' rule", () => {
    const gateSentence =
      "rather than inventing a runner the project never asked for.";
    const gateIdx = packInstallFlat.indexOf(gateSentence);
    const recordIdx = packInstallFlat.indexOf("Record the pack");
    expect(gateIdx).toBeGreaterThan(-1);
    expect(recordIdx).toBeGreaterThan(gateIdx);
    const tail = packInstallFlat.slice(recordIdx);
    expect(tail).toContain(".groundwork/installed-packs.json");
    expect(tail).not.toContain("`recommendPacks(answers)`");
    expect(packInstallFlat.trimEnd().endsWith(gateSentence)).toBe(false);
  });
});

describe("step-3-round-1.md -- files the sandbox protects (M3L-369)", () => {
  const step3Path = join(
    here,
    "..",
    "skills",
    "customize",
    "step-3-round-1.md",
  );
  const step3Flat = existsSync(step3Path)
    ? readFileSync(step3Path, "utf8").replace(/\s+/g, " ")
    : "";

  it("anchors the step-3 file", () => {
    expect(step3Flat).not.toBe("");
  });

  const clauses: [string, RegExp][] = [
    [
      "writes and deletes with the file tools, not a shell",
      /every Round 1 write and delete[^.]*(Write or Edit tool|Write\/Edit tool|file tools)[^.]*not (a )?shell/i,
    ],
    [
      "applies in both modes, in the same paragraph as the section pointer",
      /both modes[^]{0,600}Write with the file tools, then check|Write with the file tools, then check[^]{0,600}both modes/i,
    ],
    [
      "points at pack-install.md's section by its heading",
      /pack-install\.md.{0,200}Write with the file tools, then check/,
    ],
    ["runs the check", /re-hash/i],
    [
      "lists only paths that landed in round1.installed",
      /`round1\.installed`[^.]*only[^.]*landed/i,
    ],
    [
      "never puts a refused write in round1.dropped",
      /refused write[^.]*never[^.]*`round1\.dropped`/i,
    ],
    [
      "does not set progress.lastCompletedStep to step-3 while a path is not applied",
      /not applied[^.]*`progress\.lastCompletedStep`[^.]*(not|never)[^.]*`step-3`/i,
    ],
    [
      "does not start Round 2 while a path is not applied",
      /not applied[^.]*Round 2 (does not|must not|never) start/i,
    ],
  ];
  clauses.push(
    [
      "lists only paths that landed with every planned edit made, retargeting included",
      /`round1\.installed`[^.]*only paths that landed[^.]*every planned edit[^.]*retarget/i,
    ],
    [
      "does not set progress.lastCompletedStep to step-3, nor to step-3-plugins for a refused plugin entry",
      /`progress\.lastCompletedStep`[^.]*not set to `step-3`[^.]*`step-3-plugins`[^.]*refused plugin entry/i,
    ],
    [
      "has a later session handle every approved item in neither round1.installed nor round1.dropped",
      /later session[^.]*every approved addition, conflict resolution, pack and delete[^.]*neither `round1\.installed` nor `round1\.dropped`/i,
    ],
    [
      "has a later session compare all wiring and deletes with the project again, since an installed settings file can lack a pack's entry",
      /compares all the wiring and deletes with the project again[^.]*installed settings file can still lack one pack's entry/i,
    ],
    [
      "tells a fresh bootstrap, with no progress record, to run /customize again and compare each edit first so none is made twice",
      /fresh bootstrap has no progress record[^.]*run `\/customize` again[^.]*compare each edit with the project first[^.]*none is made twice/i,
    ],
    ["reads back each settings edit", /read back each settings edit/i],
    [
      "checks that each deleted file is absent",
      /check that each deleted file is absent/i,
    ],
    [
      "hands a delete the sandbox refuses to the user as an exact command",
      /a delete the sandbox refuses goes to the user as an exact command/i,
    ],
  );
  it.each(clauses)("the Round 1 paragraph %s", (_name, pattern) => {
    expect(step3Flat).toMatch(pattern);
  });
});
