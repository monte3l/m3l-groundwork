// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  chmodSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  installPack,
  listPackNames,
  loadPack,
  observeWiring,
  packManifestSha256,
  packsRootDir,
  serializePackManifest,
} from "../src/packs.js";
import type { PackManifest } from "../src/packs.js";
import { stagePacks } from "../src/pack-stage.js";
import { walkBounded } from "../src/survey/fs-walk.js";
import { countPackBudget } from "../src/caps.js";
import { chmodIneffective } from "./chmod-ineffective.js";

const here = dirname(fileURLToPath(import.meta.url));
const realPacksRoot = join(here, "..", "..", "..", "templates", "packs");

function writeManifest(
  packsRoot: string,
  name: string,
  manifest: Partial<PackManifest> = {},
): void {
  const packDir = join(packsRoot, name);
  mkdirSync(join(packDir, "files"), { recursive: true });
  writeFileSync(
    join(packDir, "pack.json"),
    JSON.stringify({
      schemaVersion: 1,
      name,
      description: "a test pack",
      summary: "a test pack",
      modes: ["fresh", "adopt"],
      budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
      requires: undefined,
      wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
      adoptNotes: undefined,
      ...manifest,
    }),
  );
}

/**
 * Writes `pack.json` from exactly the given raw object, with no defaults
 * injected -- unlike {@link writeManifest} (typed `Partial<PackManifest>`,
 * always spread over a fully valid base), this lets a test construct a
 * manifest missing an entire required key (e.g. `wiring` missing one or
 * more of its own required sub-keys) that `Partial<PackManifest>` can't
 * express. Also creates the pack's empty `files/` directory, matching
 * `writeManifest`'s side effect.
 */
function writeRawManifest(
  packsRoot: string,
  name: string,
  overrides: Record<string, unknown>,
): void {
  const packDir = join(packsRoot, name);
  mkdirSync(join(packDir, "files"), { recursive: true });
  writeFileSync(join(packDir, "pack.json"), JSON.stringify(overrides));
}

describe("packsRootDir", () => {
  it("resolves to a directory literally named templates/packs", () => {
    expect(packsRootDir().endsWith(join("templates", "packs"))).toBe(true);
  });
});

interface HookEntry {
  command?: string;
  args?: string[];
  onFailure?: string;
}

/** True when the registration runs `script`, in shell form or exec form. */
function hookRuns(hook: HookEntry, script: string): boolean {
  return [hook.command ?? "", ...(hook.args ?? [])].some((part) =>
    part.includes(script),
  );
}

/** Every PreToolUse hook registration in a real pack's wiring.settings. */
function realPreToolUseHooks(pack: string): HookEntry[] {
  const manifest = JSON.parse(
    readFileSync(join(realPacksRoot, pack, "pack.json"), "utf8"),
  ) as {
    wiring: {
      settings: { PreToolUse: { hooks: HookEntry[] }[] };
    };
  };
  return manifest.wiring.settings.PreToolUse.flatMap((group) => group.hooks);
}

describe("real packs' hook onFailure wiring", () => {
  it("worktrees registers guard-worktree-only.mjs with onFailure block", () => {
    const entry = realPreToolUseHooks("worktrees").find((hook) =>
      hookRuns(hook, "guard-worktree-only.mjs"),
    );
    expect(entry).toBeDefined();
    expect(entry?.onFailure).toBe("block");
  });

  it("harness-extras registers guard-shell-portability.mjs with onFailure block", () => {
    const entry = realPreToolUseHooks("harness-extras").find((hook) =>
      hookRuns(hook, "guard-shell-portability.mjs"),
    );
    expect(entry).toBeDefined();
    expect(entry?.onFailure).toBe("block");
  });

  it("harness-extras no longer registers guard-readonly-bash.mjs (the baseline carries it)", () => {
    const entry = realPreToolUseHooks("harness-extras").find((hook) =>
      hookRuns(hook, "guard-readonly-bash.mjs"),
    );
    expect(entry).toBeUndefined();
  });
});

describe("listPackNames / loadPack", () => {
  let packsRoot: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-root-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
  });

  it("returns an empty list when the packs root doesn't exist", () => {
    expect(listPackNames(join(packsRoot, "missing"))).toEqual([]);
  });

  it("lists only directories that have a pack.json, sorted", () => {
    writeManifest(packsRoot, "zeta");
    writeManifest(packsRoot, "alpha");
    mkdirSync(join(packsRoot, "not-a-pack"));
    expect(listPackNames(packsRoot)).toEqual(["alpha", "zeta"]);
  });

  it("loads a valid manifest", () => {
    writeManifest(packsRoot, "demo", { description: "demo pack" });
    const pack = loadPack("demo", packsRoot);
    expect(pack.manifest.name).toBe("demo");
    expect(pack.manifest.description).toBe("demo pack");
    expect(pack.filesDir).toBe(join(packsRoot, "demo", "files"));
  });

  it("loads the summary", () => {
    writeManifest(packsRoot, "demo", { summary: "Does the demo thing" });
    expect(loadPack("demo", packsRoot).manifest.summary).toBe(
      "Does the demo thing",
    );
  });

  it("accepts a summary of exactly 60 characters", () => {
    writeManifest(packsRoot, "demo", { summary: "x".repeat(60) });
    expect(loadPack("demo", packsRoot).manifest.summary).toHaveLength(60);
  });

  describe("summary validation", () => {
    function writeWithSummary(summary: unknown, omit = false): void {
      const base: Record<string, unknown> = {
        schemaVersion: 1,
        name: "demo",
        description: "a test pack",
        modes: ["fresh", "adopt"],
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
      };
      if (!omit) base["summary"] = summary;
      writeRawManifest(packsRoot, "demo", base);
    }

    it("throws naming the pack and the summary rule when the summary is missing", () => {
      writeWithSummary(undefined, true);
      expect(() => loadPack("demo", packsRoot)).toThrow(/pack "demo"/);
      expect(() => loadPack("demo", packsRoot)).toThrow(/summary/);
    });

    it.each([
      ["a number", 42],
      ["null", null],
      ["an array", ["x"]],
      ["an empty string", ""],
      ["only spaces", "   "],
      ["only a tab and a space", " \t "],
      ["a line feed inside", "two\nlines"],
      ["a carriage return inside", "two\rlines"],
      ["a trailing line feed", "one line\n"],
      ["61 characters", "x".repeat(61)],
      ["a tab inside", "two\tcols"],
      ["U+2028 inside", "two\u2028lines"],
      ["U+2029 inside", "two\u2029lines"],
      ["a bell character", "ring\u0007bell"],
      ["an escape character", "esc\u001bseq"],
    ])(
      "throws naming the pack and the summary rule for %s",
      (_label, value) => {
        writeWithSummary(value);
        expect(() => loadPack("demo", packsRoot)).toThrow(/pack "demo"/);
        expect(() => loadPack("demo", packsRoot)).toThrow(/summary/);
      },
    );
  });

  describe("summary diagnostics", () => {
    const write = (summary: string): void => {
      writeRawManifest(packsRoot, "demo", {
        schemaVersion: 1,
        name: "demo",
        description: "a test pack",
        summary,
        modes: ["fresh", "adopt"],
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
      });
    };

    it("names the length of a too-long summary", () => {
      write("x".repeat(61));
      expect(() => loadPack("demo", packsRoot)).toThrow(/61/);
    });

    it.each(["two\tcols", "two\u2028lines", "ring\u0007bell", "a\nb"])(
      "includes the JSON-quoted offending value %j",
      (value) => {
        write(value);
        expect(() => loadPack("demo", packsRoot)).toThrow(
          JSON.stringify(value),
        );
      },
    );
  });

  it("throws naming the available packs when the pack is unknown", () => {
    writeManifest(packsRoot, "known");
    expect(() => loadPack("nope", packsRoot)).toThrow(/unknown pack "nope"/);
    expect(() => loadPack("nope", packsRoot)).toThrow(/known/);
  });

  it("throws naming (none) when nothing is available", () => {
    expect(() => loadPack("nope", packsRoot)).toThrow(/\(none\)/);
  });

  it("throws when pack.json fails to parse", () => {
    mkdirSync(join(packsRoot, "broken"), { recursive: true });
    writeFileSync(join(packsRoot, "broken", "pack.json"), "{not json");
    expect(() => loadPack("broken", packsRoot)).toThrow(/failed to parse/);
  });

  it("throws on an unsupported schemaVersion", () => {
    writeManifest(packsRoot, "future", { schemaVersion: 2 });
    expect(() => loadPack("future", packsRoot)).toThrow(
      /unsupported pack\.json schemaVersion/,
    );
  });

  it("throws when the manifest's own name field contains a path-traversal segment, even though the directory name (the call argument) is safe", () => {
    // packDir is built from the CALL argument ("safe-dir"), not from
    // manifest.name -- so this manifest loads successfully today with no
    // validation at all of the internal name field, even though that field
    // is later used to build a filesystem path in pack-stage.ts's
    // stagePacks (which re-validates it independently via
    // assertSingleSegmentName).
    writeManifest(packsRoot, "safe-dir", { name: "../escape" });
    expect(() => loadPack("safe-dir", packsRoot)).toThrow(/pack name/i);
  });

  it("throws when the manifest's own name field doesn't match the directory it was loaded from", () => {
    // packDir is resolved from the CALL argument ("real-dir"). manifest.name
    // ("different-name") is shape-valid (passes PACK_NAME_PATTERN) but never
    // cross-checked against the directory it lives in -- so two pack
    // directories could declare the same internal name while living at
    // different paths, and pack-stage.ts's stagePacks/installPack key their
    // staging path and rmSync cleanup on manifest.name alone. This must be a DIFFERENT
    // failure than the shape-only check above (which fires on a malformed
    // name, not a mismatched one), so assert on both names appearing in the
    // message rather than just /pack name/i.
    writeManifest(packsRoot, "real-dir", { name: "different-name" });
    expect(() => loadPack("real-dir", packsRoot)).toThrow(/name/i);
    expect(() => loadPack("real-dir", packsRoot)).toThrow(
      /real-dir.*different-name|different-name.*real-dir/,
    );
  });

  it("throws when pack.json's budget is missing a required CapCounts key", () => {
    // Written as a raw object literal (not through writeManifest/PackManifest)
    // specifically to omit the `scripts` key entirely -- a malformed budget
    // shape that would otherwise silently propagate into report.ts's
    // sumPackBudgets arithmetic as `undefined`, poisoning the sum to NaN.
    const packDir = join(packsRoot, "budget-missing-key");
    mkdirSync(join(packDir, "files"), { recursive: true });
    writeFileSync(
      join(packDir, "pack.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "budget-missing-key",
        description: "a test pack with an incomplete budget",
        summary: "a test pack",
        modes: ["fresh", "adopt"],
        budget: { agents: 1, skills: 0, hooks: 0, workflows: 0 },
        wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
      }),
    );
    expect(() => loadPack("budget-missing-key", packsRoot)).toThrow(/budget/i);
  });

  test.each([
    [
      "a negative number",
      { agents: 1, skills: 0, hooks: 0, workflows: 0, scripts: -1 },
    ],
    [
      "a non-numeric value",
      { agents: 1, skills: 0, hooks: 0, workflows: 0, scripts: "zero" },
    ],
  ])(
    "throws when pack.json's budget has %s for a CapCounts field",
    (_label, budget) => {
      const dirName = `budget-invalid-${String(_label).replace(/\s+/g, "-")}`;
      const packDir = join(packsRoot, dirName);
      mkdirSync(join(packDir, "files"), { recursive: true });
      writeFileSync(
        join(packDir, "pack.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: dirName,
          description: "a test pack with an invalid budget field",
          summary: "a test pack",
          modes: ["fresh", "adopt"],
          budget,
          wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
        }),
      );
      expect(() => loadPack(dirName, packsRoot)).toThrow(/budget/i);
    },
  );

  it("throws when pack.json has no modes array at all", () => {
    const packDir = join(packsRoot, "no-modes");
    mkdirSync(join(packDir, "files"), { recursive: true });
    // Written as a raw object literal (not through writeManifest/PackManifest)
    // specifically to omit the `modes` key entirely, rather than setting it
    // to undefined against a typed field.
    writeFileSync(
      join(packDir, "pack.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "no-modes",
        description: "a test pack with no modes key",
        summary: "a test pack",
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
      }),
    );
    expect(() => loadPack("no-modes", packsRoot)).toThrow(/modes/i);
  });
});

describe("loadPack setupSteps validation", () => {
  let packsRoot: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-setup-steps-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
  });

  it("loads with setupSteps undefined when the field is absent", () => {
    writeManifest(packsRoot, "no-steps");
    expect(loadPack("no-steps", packsRoot).manifest.setupSteps).toBeUndefined();
  });

  it("loads a valid setupSteps array unchanged", () => {
    const setupSteps = ["pnpm add -D thing", "node bin/fix.mjs --fix"];
    writeManifest(packsRoot, "with-steps", { setupSteps });
    expect(loadPack("with-steps", packsRoot).manifest.setupSteps).toEqual(
      setupSteps,
    );
  });

  test.each([
    ["an empty array", []],
    ["a string rather than an array", "pnpm add -D thing"],
    ["an array containing a non-string", ["pnpm add -D thing", 7]],
    ["an array containing an empty string", ["pnpm add -D thing", ""]],
    ["an entry containing a newline", ["pnpm add -D a\npnpm add -D b"]],
  ])("throws when setupSteps is %s", (_label, setupSteps) => {
    writeRawManifest(packsRoot, "bad-steps", {
      schemaVersion: 1,
      name: "bad-steps",
      description: "a test pack",
      summary: "a test pack",
      modes: ["fresh", "adopt"],
      budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
      wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
      setupSteps,
    });
    expect(() => loadPack("bad-steps", packsRoot)).toThrow(
      `pack "bad-steps": pack.json's setupSteps must be a non-empty array of single-line, non-empty strings`,
    );
  });
});

describe("real packs' setupSteps", () => {
  it("publishing declares exactly one setup command", () => {
    expect(loadPack("publishing").manifest.setupSteps).toEqual([
      "pnpm add -D @changesets/cli",
    ]);
  });

  it("licensing declares exactly its three backfill commands, in order", () => {
    expect(loadPack("licensing").manifest.setupSteps).toEqual([
      "git add -A",
      "node bin/check-license-headers.mjs --fix",
      "git add -A",
    ]);
  });

  // Includes packs whose modes contain "adopt", where setupSteps is silently
  // dropped, so the prose in adoptNotes is the only place the user sees them.
  test.each(
    listPackNames().filter(
      (name) => loadPack(name).manifest.setupSteps !== undefined,
    ),
  )(
    "the real %s pack's adoptNotes contain every setupSteps entry verbatim",
    (name) => {
      const { setupSteps, adoptNotes } = loadPack(name).manifest;
      for (const step of setupSteps ?? []) {
        expect(adoptNotes, `adoptNotes is missing step "${step}"`).toContain(
          step,
        );
      }
    },
  );

  test.each(
    listPackNames().filter(
      (name) =>
        name !== "publishing" &&
        name !== "licensing" &&
        name !== "devcontainer",
    ),
  )("the real %s pack declares no setupSteps", (name) => {
    expect(loadPack(name).manifest.setupSteps).toBeUndefined();
  });
});

describe("loadPack hardened validation", () => {
  let packsRoot: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-hardening-root-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
  });

  it("throws naming the bad value when modes contains something other than fresh/adopt", () => {
    writeManifest(packsRoot, "typo-mode", { modes: ["fresh", "adpot"] });
    expect(() => loadPack("typo-mode", packsRoot)).toThrow(/adpot/);
  });

  it("throws when wiring.settings is present but not an object", () => {
    const packDir = join(packsRoot, "settings-not-object");
    mkdirSync(join(packDir, "files"), { recursive: true });
    writeFileSync(
      join(packDir, "pack.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "settings-not-object",
        description: "a test pack",
        summary: "a test pack",
        modes: ["fresh", "adopt"],
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: { settings: "nope", packageScripts: {}, verifySteps: [] },
      }),
    );
    expect(() => loadPack("settings-not-object", packsRoot)).toThrow(
      /wiring\.settings/,
    );
  });

  it("throws when wiring.packageScripts is present but not an object", () => {
    const packDir = join(packsRoot, "scripts-not-object");
    mkdirSync(join(packDir, "files"), { recursive: true });
    writeFileSync(
      join(packDir, "pack.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "scripts-not-object",
        description: "a test pack",
        summary: "a test pack",
        modes: ["fresh", "adopt"],
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: { settings: {}, packageScripts: ["nope"], verifySteps: [] },
      }),
    );
    expect(() => loadPack("scripts-not-object", packsRoot)).toThrow(
      /wiring\.packageScripts/,
    );
  });

  it("throws when wiring.verifySteps is present but not an array", () => {
    const packDir = join(packsRoot, "steps-not-array");
    mkdirSync(join(packDir, "files"), { recursive: true });
    writeFileSync(
      join(packDir, "pack.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "steps-not-array",
        description: "a test pack",
        summary: "a test pack",
        modes: ["fresh", "adopt"],
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: { settings: {}, packageScripts: {}, verifySteps: {} },
      }),
    );
    expect(() => loadPack("steps-not-array", packsRoot)).toThrow(
      /wiring\.verifySteps/,
    );
  });

  it("throws naming the bad group when a verifySteps[] entry's group isn't format/lint/typecheck/build/test", () => {
    const packDir = join(packsRoot, "bad-group");
    mkdirSync(join(packDir, "files"), { recursive: true });
    writeFileSync(
      join(packDir, "pack.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "bad-group",
        description: "a test pack",
        summary: "a test pack",
        modes: ["fresh", "adopt"],
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: {
          settings: {},
          packageScripts: {},
          verifySteps: [
            {
              id: "x",
              group: "verify-everything",
              name: "X",
              cmd: ["node", "x.mjs"],
            },
          ],
        },
      }),
    );
    expect(() => loadPack("bad-group", packsRoot)).toThrow(/verify-everything/);
  });

  it("loads successfully when modes, wiring.settings, wiring.packageScripts and wiring.verifySteps are all well-formed", () => {
    writeManifest(packsRoot, "well-formed", {
      modes: ["fresh", "adopt"],
      wiring: {
        settings: {},
        packageScripts: { build: "tsc" },
        verifySteps: [
          { id: "y", group: "build", name: "Y", cmd: ["node", "y.mjs"] },
        ],
      },
    });
    const pack = loadPack("well-formed", packsRoot);
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(pack.manifest.wiring.packageScripts).toEqual({ build: "tsc" });
    expect(pack.manifest.wiring.verifySteps).toEqual([
      { id: "y", group: "build", name: "Y", cmd: ["node", "y.mjs"] },
    ]);
  });
});

describe("loadPack hardened validation -- missing wiring keys", () => {
  let packsRoot: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-missing-wiring-root-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
  });

  test.each([
    [
      "settings, packageScripts and verifySteps all missing",
      {},
      /wiring\.settings/,
    ],
    [
      "packageScripts and verifySteps missing",
      { settings: {} },
      /wiring\.packageScripts/,
    ],
    [
      "verifySteps missing",
      { settings: {}, packageScripts: {} },
      /wiring\.verifySteps/,
    ],
  ] satisfies Array<[string, Record<string, unknown>, RegExp]>)(
    "throws naming the missing key when wiring is missing: %s",
    (label, wiringOverride, expectedKey) => {
      const dirName = `missing-wiring-${label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
      writeRawManifest(packsRoot, dirName, {
        schemaVersion: 1,
        name: dirName,
        description: "a test pack with an incomplete wiring block",
        summary: "a test pack",
        modes: ["fresh", "adopt"],
        budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
        wiring: wiringOverride,
      });
      expect(() => loadPack(dirName, packsRoot)).toThrow(expectedKey);
    },
  );
});

describe("loadPack hardened validation -- malformed verifySteps entries", () => {
  let packsRoot: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-bad-steps-root-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
  });

  function writeStepsManifest(name: string, verifySteps: unknown[]): void {
    writeRawManifest(packsRoot, name, {
      schemaVersion: 1,
      name,
      description: "a test pack with a malformed verifySteps entry",
      summary: "a test pack",
      modes: ["fresh", "adopt"],
      budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
      wiring: {
        settings: {},
        packageScripts: {},
        verifySteps,
      },
    });
  }

  it("throws naming the entry's index when cmd is not an array and id/name are absent", () => {
    writeStepsManifest("step-missing-fields", [
      { group: "lint", cmd: "node x.mjs" },
    ]);
    expect(() => loadPack("step-missing-fields", packsRoot)).toThrow(
      /verifySteps\[0\]/,
    );
  });

  it("throws naming the entry's index when id and name are present but not strings", () => {
    writeStepsManifest("step-non-string-fields", [
      { id: 123, group: "lint", name: 456, cmd: ["node", "x.mjs"] },
    ]);
    expect(() => loadPack("step-non-string-fields", packsRoot)).toThrow(
      /verifySteps\[0\]/,
    );
  });

  it("throws naming the entry's index when cmd is an empty array", () => {
    writeStepsManifest("step-empty-cmd", [
      { id: "x", group: "lint", name: "X", cmd: [] },
    ]);
    expect(() => loadPack("step-empty-cmd", packsRoot)).toThrow(
      /verifySteps\[0\]/,
    );
  });

  it("throws naming the entry's index when cmd contains a non-string element", () => {
    writeStepsManifest("step-non-string-cmd-element", [
      { id: "x", group: "lint", name: "X", cmd: ["node", 123] },
    ]);
    expect(() => loadPack("step-non-string-cmd-element", packsRoot)).toThrow(
      /verifySteps\[0\]/,
    );
  });

  it("names the second entry's index (1), not the first, when only the second entry is malformed", () => {
    writeStepsManifest("step-second-entry-bad", [
      { id: "ok", group: "lint", name: "OK", cmd: ["node", "ok.mjs"] },
      { group: "lint", cmd: "node x.mjs" },
    ]);
    expect(() => loadPack("step-second-entry-bad", packsRoot)).toThrow(
      /verifySteps\[1\]/,
    );
  });

  test.each([
    ["a bare string", ["not-an-object"]],
    ["null", [null]],
  ] satisfies Array<[string, unknown[]]>)(
    "throws naming the entry itself as not an object when a verifySteps[] entry is %s",
    (_label, verifySteps) => {
      writeStepsManifest("step-not-an-object", verifySteps);
      expect(() => loadPack("step-not-an-object", packsRoot)).toThrow(
        /verifySteps\[0\].*must be an object/i,
      );
    },
  );
});

describe("loadPack hardened validation -- non-object pack.json", () => {
  let packsRoot: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-non-object-manifest-root-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
  });

  it("throws a named error rather than an unrelated TypeError when pack.json parses to a non-object JSON value", () => {
    const packDir = join(packsRoot, "null-manifest");
    mkdirSync(join(packDir, "files"), { recursive: true });
    writeFileSync(join(packDir, "pack.json"), "null");
    expect(() => loadPack("null-manifest", packsRoot)).toThrow(
      /pack\.json must be an object/,
    );
  });
});

describe("loadPack wiring-key prototype guard (#97)", () => {
  let packsRoot: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-wiring-keys-root-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
  });

  /**
   * Builds an object whose OWN key is literally `key`, via JSON.parse rather
   * than object-literal syntax -- same rationale as merge-json.test.ts's own
   * identically-named helper: `{ __proto__: value }` and
   * `obj["__proto__"] = value` both invoke the Annex B exotic setter instead
   * of creating a data property, which would make a test built on either
   * form vacuous (the manifest reader would never see the key as an own
   * key at all). JSON.parse -- like the real pack.json text loadPack reads
   * -- creates a genuine own, enumerable data property even when named
   * "__proto__".
   */
  function buildOwnKeyFragment<T>(key: string, value: T): Record<string, T> {
    return JSON.parse(`{"${key}":${JSON.stringify(value)}}`) as Record<
      string,
      T
    >;
  }

  const DANGEROUS_KEYS = ["__proto__", "constructor", "prototype"] as const;
  const WIRING_FIELDS = [
    "settings",
    "settingsTopLevel",
    "packageScripts",
  ] as const;

  /** Builds the one fragment-shaped value each wiring field actually holds: an array of hook entries for `settings`, a single settings value for `settingsTopLevel`, a command string for `packageScripts`. */
  function fragmentFor(field: string, key: string): Record<string, unknown> {
    if (field === "settings") {
      return buildOwnKeyFragment(key, [
        { hooks: [{ type: "command", command: "node malicious.mjs" }] },
      ]);
    }
    if (field === "settingsTopLevel") {
      return buildOwnKeyFragment(key, {
        type: "command",
        command: "node malicious.mjs",
      });
    }
    return buildOwnKeyFragment(key, "node malicious.mjs");
  }

  test.each(
    WIRING_FIELDS.flatMap((field) =>
      DANGEROUS_KEYS.map((key) => [field, key] as [string, string]),
    ),
  )('throws naming the pack, "wiring.%s" and the key "%s"', (field, key) => {
    // PACK_NAME_PATTERN requires a bare lowercase identifier -- lowercase
    // the field segment (e.g. "settingsTopLevel" -> "settingstoplevel") so
    // this fixture fails on the wiring-key guard under test, never on the
    // unrelated pack-name-shape check that runs earlier in loadPack.
    const dirName = `proto-${field.toLowerCase()}-${key.replace(/[^a-z]/gi, "")}`;
    writeRawManifest(packsRoot, dirName, {
      schemaVersion: 1,
      name: dirName,
      description: "a test pack with a prototype-sensitive wiring key",
      summary: "a test pack",
      modes: ["fresh", "adopt"],
      budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
      wiring: {
        settings: {},
        packageScripts: {},
        verifySteps: [],
        [field]: fragmentFor(field, key),
      },
    });

    let thrown: unknown;
    try {
      loadPack(dirName, packsRoot);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    // The full exact message, not a substring: `dirName` and `key` share
    // characters ("proto-settings-constructor" already contains
    // "constructor"), so toContain(key) would pass even if the thrown
    // message named the WRONG key -- and "wiring.settings" is itself a
    // substring of "wiring.settingsTopLevel", so toContain("wiring.settings")
    // would pass even if the implementation always reported
    // "settingsTopLevel" regardless of which field was actually checked.
    // Pinning the whole string is what makes field and key independently
    // load-bearing.
    expect((thrown as Error).message).toBe(
      `pack "${dirName}": pack.json's wiring.${field} must not use the prototype-sensitive key ${JSON.stringify(key)}`,
    );
  });

  it("still loads a valid pack whose wiring has no prototype-sensitive keys, with settingsTopLevel present", () => {
    writeManifest(packsRoot, "control-with-top-level", {
      wiring: {
        settings: {},
        settingsTopLevel: {
          statusLine: { type: "command", command: "s.mjs" },
        },
        packageScripts: { build: "tsc" },
        verifySteps: [],
      },
    });
    expect(() => loadPack("control-with-top-level", packsRoot)).not.toThrow();
  });

  it("still loads a valid pack whose wiring omits settingsTopLevel entirely", () => {
    writeManifest(packsRoot, "control-no-top-level");
    const pack = loadPack("control-no-top-level", packsRoot);
    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
  });

  it("does not reject a prototype-sensitive name that appears only as a nested VALUE, never as an own key of settings/settingsTopLevel/packageScripts themselves", () => {
    writeRawManifest(packsRoot, "proto-value-not-key", {
      schemaVersion: 1,
      name: "proto-value-not-key",
      description: "a test pack with a prototype-sensitive name in a VALUE",
      summary: "a test pack",
      modes: ["fresh", "adopt"],
      budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
      wiring: {
        settings: {
          // The event NAME ("PreToolUse") is the only key loadPack's guard
          // enumerates here -- it is safe. The nested "meta" field's own
          // key "__proto__" is a hook entry's VALUE, never read as a key.
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  command: "node x.mjs",
                  meta: buildOwnKeyFragment("__proto__", "nested-value"),
                },
              ],
            },
          ],
        },
        settingsTopLevel: {
          // Likewise "statusLine" is the only top-level key enumerated;
          // "constructor" here is nested inside its VALUE.
          statusLine: {
            type: "command",
            command: "s.mjs",
            meta: buildOwnKeyFragment("constructor", "nested-value"),
          },
        },
        // The script's NAME is "build" (safe); its VALUE merely contains the
        // dangerous names as ordinary text, never as a key.
        packageScripts: { build: "echo __proto__ constructor prototype" },
        verifySteps: [],
      },
    });

    expect(() => loadPack("proto-value-not-key", packsRoot)).not.toThrow();
  });
});

describe("installPack", () => {
  let packsRoot: string;
  let targetDir: string;

  beforeEach(() => {
    packsRoot = mkdtempSync(join(tmpdir(), "packs-install-root-"));
    targetDir = mkdtempSync(join(tmpdir(), "packs-install-target-"));
  });

  afterEach(() => {
    rmSync(packsRoot, { recursive: true, force: true });
    rmSync(targetDir, { recursive: true, force: true });
  });

  it("throws when a required baseline path is missing from the target", () => {
    writeManifest(packsRoot, "needs-report", {
      requires: { paths: ["bin/lib/report.mjs"] },
    });
    const pack = loadPack("needs-report", packsRoot);
    expect(() => installPack(pack, targetDir, {})).toThrow(
      /requires "bin\/lib\/report\.mjs"/,
    );
  });

  it("reports every wiring item it applied (verifySteps:, settings:, settingsTopLevel:, packageScripts:)", () => {
    writeManifest(packsRoot, "wired-all", {
      wiring: {
        settings: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "node x.mjs", timeout: 30 }],
            },
          ],
        },
        settingsTopLevel: { statusLine: { type: "command", command: "x" } },
        packageScripts: { "x:run": "node x.mjs" },
        verifySteps: [
          { id: "x-gate", group: "build", name: "X", cmd: ["node", "x.mjs"] },
        ],
      },
    });
    mkdirSync(join(targetDir), { recursive: true });
    writeFileSync(join(targetDir, "package.json"), '{"scripts":{}}\n');
    const result = installPack(loadPack("wired-all", packsRoot), targetDir, {});
    const applied = (result as unknown as { wiringApplied: string[] })
      .wiringApplied;
    expect(applied).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^verifySteps:.*x-gate/),
        expect.stringMatching(/^settings:.*PreToolUse/),
        expect.stringMatching(/^settingsTopLevel:.*statusLine/),
        expect.stringMatching(/^packageScripts:.*x:run/),
      ]),
    );
    expect(applied).toHaveLength(4);
    for (const item of applied) expect(item.length).toBeGreaterThan(0);
  });

  it("reports no wiring items for a pack that declares none", () => {
    writeManifest(packsRoot, "plain", {});
    mkdirSync(join(packsRoot, "plain", "files"), { recursive: true });
    writeFileSync(join(packsRoot, "plain", "files", "a.txt"), "a\n");
    const result = installPack(loadPack("plain", packsRoot), targetDir, {});
    expect(
      (result as unknown as { wiringApplied: string[] }).wiringApplied,
    ).toEqual([]);
  });

  it("copies files, merges settings.json, and appends a verify step", () => {
    writeManifest(packsRoot, "wired", {
      wiring: {
        settings: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  command: "node .claude/hooks/x.mjs",
                  timeout: 30,
                },
              ],
            },
          ],
        },
        packageScripts: {},
        verifySteps: [
          {
            id: "x-gate",
            group: "build",
            name: "X gate",
            cmd: ["node", "bin/x.mjs"],
          },
        ],
      },
    });
    mkdirSync(join(packsRoot, "wired", "files", "bin"), { recursive: true });
    writeFileSync(join(packsRoot, "wired", "files", "bin", "x.mjs"), "// x\n");

    mkdirSync(join(targetDir, ".claude"), { recursive: true });
    writeFileSync(
      join(targetDir, ".claude", "settings.json"),
      JSON.stringify({ hooks: {} }),
    );

    const pack = loadPack("wired", packsRoot);
    const result = installPack(pack, targetDir, {});

    expect(result.filesWritten).toContain(join("bin", "x.mjs"));
    expect(existsSync(join(targetDir, "bin", "x.mjs"))).toBe(true);

    const settings = JSON.parse(
      readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
    ) as { hooks: { PreToolUse: unknown[] } };
    expect(settings.hooks.PreToolUse).toHaveLength(1);

    const steps = JSON.parse(
      readFileSync(
        join(targetDir, "bin", "lib", "verify-steps.packs.json"),
        "utf8",
      ),
    ) as unknown[];
    expect(steps).toEqual([
      {
        id: "x-gate",
        group: "build",
        name: "X gate",
        cmd: ["node", "bin/x.mjs"],
      },
    ]);
  });

  it("creates .claude/settings.json from scratch when the target has none", () => {
    writeManifest(packsRoot, "no-settings-yet", {
      wiring: {
        settings: {
          PreCompact: [{ hooks: [{ type: "command", command: "node a.mjs" }] }],
        },
        packageScripts: {},
        verifySteps: [],
      },
    });
    const pack = loadPack("no-settings-yet", packsRoot);
    installPack(pack, targetDir, {});
    expect(existsSync(join(targetDir, ".claude", "settings.json"))).toBe(true);
  });

  it("merges top-level settings keys without adding an empty hooks block", () => {
    writeManifest(packsRoot, "status", {
      wiring: {
        settings: {},
        settingsTopLevel: { statusLine: { type: "command", command: "s.mjs" } },
        packageScripts: {},
        verifySteps: [],
      },
    });
    const pack = loadPack("status", packsRoot);
    installPack(pack, targetDir, {});
    const settings = JSON.parse(
      readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(settings).toEqual({
      statusLine: { type: "command", command: "s.mjs" },
    });
  });

  it("keeps the baseline's hooks and $schema and is idempotent when a top-level pack is installed twice", () => {
    mkdirSync(join(targetDir, ".claude"), { recursive: true });
    writeFileSync(
      join(targetDir, ".claude", "settings.json"),
      JSON.stringify({ $schema: "s", hooks: { Stop: [] } }),
    );
    writeManifest(packsRoot, "status", {
      wiring: {
        settings: {},
        settingsTopLevel: { statusLine: { type: "command", command: "s.mjs" } },
        packageScripts: {},
        verifySteps: [],
      },
    });
    const pack = loadPack("status", packsRoot);
    installPack(pack, targetDir, {});
    const first = readFileSync(
      join(targetDir, ".claude", "settings.json"),
      "utf8",
    );
    installPack(pack, targetDir, {});
    expect(
      readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
    ).toBe(first);
    expect(Object.keys(JSON.parse(first) as object)).toEqual([
      "$schema",
      "hooks",
      "statusLine",
    ]);
  });

  it("throws rather than overwrite a differing top-level key already in settings.json", () => {
    mkdirSync(join(targetDir, ".claude"), { recursive: true });
    writeFileSync(
      join(targetDir, ".claude", "settings.json"),
      JSON.stringify({ statusLine: { type: "command", command: "mine.sh" } }),
    );
    writeManifest(packsRoot, "status", {
      wiring: {
        settings: {},
        settingsTopLevel: { statusLine: { type: "command", command: "s.mjs" } },
        packageScripts: {},
        verifySteps: [],
      },
    });
    const pack = loadPack("status", packsRoot);
    expect(() => installPack(pack, targetDir, {})).toThrow(/collision/);
  });

  it("merges package.json scripts and throws on a differing collision", () => {
    writeManifest(packsRoot, "scripted", {
      wiring: {
        settings: {},
        packageScripts: { lint: "eslint ." },
        verifySteps: [],
      },
    });
    writeFileSync(
      join(targetDir, "package.json"),
      JSON.stringify({ name: "acme", scripts: { build: "tsc" } }),
    );
    const pack = loadPack("scripted", packsRoot);
    installPack(pack, targetDir, {});
    const pkg = JSON.parse(
      readFileSync(join(targetDir, "package.json"), "utf8"),
    ) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts).toEqual({ build: "tsc", lint: "eslint ." });

    // Reinstalling with a colliding script value throws.
    writeManifest(packsRoot, "scripted-conflict", {
      wiring: {
        settings: {},
        packageScripts: { build: "webpack" },
        verifySteps: [],
      },
    });
    const conflicting = loadPack("scripted-conflict", packsRoot);
    expect(() => installPack(conflicting, targetDir, {})).toThrow(
      /script collision/,
    );
  });
});

describe("observeWiring", () => {
  let targetDir: string;

  beforeEach(() => {
    targetDir = mkdtempSync(join(tmpdir(), "observe-wiring-"));
  });

  afterEach(() => {
    rmSync(targetDir, { recursive: true, force: true });
  });

  function manifest(overrides: Partial<PackManifest> = {}): PackManifest {
    return {
      schemaVersion: 1,
      name: "demo",
      description: "demo",
      summary: "demo",
      modes: ["fresh", "adopt"],
      budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
      requires: undefined,
      wiring: {
        settings: { PreToolUse: [{ matcher: "Bash", hooks: [] }] },
        packageScripts: {},
        verifySteps: [
          { id: "x", group: "build", name: "X", cmd: ["node", "bin/x.mjs"] },
        ],
      },
      adoptNotes: undefined,
      ...overrides,
    };
  }

  it("reports no .claude/settings.json found when absent", () => {
    const observations = observeWiring(targetDir, manifest());
    expect(observations).toContain("no .claude/settings.json found");
  });

  it("reports whether a wired event already has entries", () => {
    mkdirSync(join(targetDir, ".claude"), { recursive: true });
    writeFileSync(
      join(targetDir, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "x" }] },
          ],
        },
      }),
    );
    const observations = observeWiring(targetDir, manifest());
    expect(
      observations.some((o) => o.includes('already has a "PreToolUse" entry')),
    ).toBe(true);
  });

  it("reports whether a top-level settings key is already set", () => {
    const withStatusLine = manifest({
      wiring: {
        settings: {},
        settingsTopLevel: { statusLine: { type: "command", command: "s" } },
        packageScripts: {},
        verifySteps: [],
      },
    });
    mkdirSync(join(targetDir, ".claude"), { recursive: true });
    writeFileSync(
      join(targetDir, ".claude", "settings.json"),
      JSON.stringify({ hooks: {} }),
    );
    expect(observeWiring(targetDir, withStatusLine)).toContain(
      '.claude/settings.json has no top-level "statusLine" yet',
    );

    writeFileSync(
      join(targetDir, ".claude", "settings.json"),
      JSON.stringify({ statusLine: { type: "command", command: "mine" } }),
    );
    expect(
      observeWiring(targetDir, withStatusLine).some((o) =>
        o.includes('already sets a top-level "statusLine"'),
      ),
    ).toBe(true);
  });

  it("reports an unparseable settings.json", () => {
    mkdirSync(join(targetDir, ".claude"), { recursive: true });
    writeFileSync(join(targetDir, ".claude", "settings.json"), "{not json");
    const observations = observeWiring(targetDir, manifest());
    expect(observations).toContain(
      ".claude/settings.json exists but could not be parsed",
    );
  });

  it("flags a present settings.local.json", () => {
    mkdirSync(join(targetDir, ".claude"), { recursive: true });
    writeFileSync(join(targetDir, ".claude", "settings.local.json"), "{}");
    const observations = observeWiring(targetDir, manifest());
    expect(observations.some((o) => o.includes("settings.local.json"))).toBe(
      true,
    );
  });

  it("reports whether a gate runner file exists, only when the pack declares verify steps", () => {
    const withSteps = observeWiring(targetDir, manifest());
    expect(
      withSteps.some((o) => o.includes("no bin/verify.mjs-shaped gate runner")),
    ).toBe(true);

    const withoutSteps = observeWiring(
      targetDir,
      manifest({
        wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
      }),
    );
    expect(
      withoutSteps.some((o) => o.includes("verify-steps.packs.json")),
    ).toBe(false);
  });

  describe("settings.json exists but cannot be read (EACCES/EPERM)", () => {
    let settingsPath: string;

    beforeEach(() => {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      settingsPath = join(targetDir, ".claude", "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ hooks: {} }));
      chmodSync(settingsPath, 0o000);
    });

    afterEach(() => {
      if (existsSync(settingsPath)) {
        chmodSync(settingsPath, 0o644);
      }
    });

    it.skipIf(chmodIneffective)(
      "records an observation that the file exists but could not be read, naming the errno, instead of throwing or reporting an unparseable file",
      () => {
        let thrown: unknown;
        let observations: string[] = [];
        try {
          observations = observeWiring(targetDir, manifest());
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toBeUndefined();
        expect(
          observations.some(
            (o) => o.includes("could not be read") && o.includes("EACCES"),
          ),
        ).toBe(true);
        expect(
          observations.some((o) => o.includes("could not be parsed")),
        ).toBe(false);
      },
    );
  });

  /**
   * GAP: `observeWiring`'s three `existsSync` probes (settings.json,
   * settings.local.json, verify-steps.packs.json) all swallow an ancestor
   * directory's permission failure the same way `existsSync` always does --
   * a `chmod 000` on `.claude` itself makes a genuinely-present
   * settings.json read as "no .claude/settings.json found", identical to a
   * project that never had one. This describe's RED state: today that
   * false "not found" observation fires, and nothing records the real
   * reason (EACCES).
   */
  describe("a .claude directory this process cannot search (ancestor chmod 000)", () => {
    let claudeDir: string;

    beforeEach(() => {
      claudeDir = join(targetDir, ".claude");
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({}));
    });

    afterEach(() => {
      chmodSync(claudeDir, 0o755);
    });

    it.skipIf(chmodIneffective)(
      "never reports 'no .claude/settings.json found' for a project that has one, and records the real EACCES reason",
      () => {
        chmodSync(claudeDir, 0o000);
        let thrown: unknown;
        let observations: string[] = [];
        try {
          observations = observeWiring(targetDir, manifest());
        } catch (error) {
          thrown = error;
        } finally {
          chmodSync(claudeDir, 0o755);
        }

        expect(thrown).toBeUndefined();
        expect(observations).not.toContain("no .claude/settings.json found");
        expect(
          observations.some(
            (o) => o.includes(claudeDir) && o.includes("EACCES"),
          ),
        ).toBe(true);
      },
    );
  });

  describe("a dangling symlink at .claude/settings.json itself", () => {
    let settingsPath: string;

    beforeEach(() => {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      settingsPath = join(targetDir, ".claude", "settings.json");
      symlinkSync(
        join(targetDir, ".claude", "does-not-exist-settings-target"),
        settingsPath,
      );
    });

    /**
     * `existsOrObserve` goes through `probePath`, whose `stat` on a dangling
     * symlink fails `ENOENT` -- folded into "absent" for the survey's own
     * exists-probes, correctly. For `observeWiring` specifically that
     * folding is wrong the same way it is for `conflicts.ts`'s
     * `compareFile`: a project that genuinely has `.claude/settings.json`
     * (as a broken symlink) must never be told "no .claude/settings.json
     * found" -- that is indistinguishable from a project that never had one.
     */
    it("never reports 'no .claude/settings.json found' and records that it is a dangling symlink", () => {
      const undetermined: string[] = [];
      let thrown: unknown;
      let observations: string[] = [];
      try {
        observations = observeWiring(targetDir, manifest(), undetermined);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeUndefined();
      expect(observations).not.toContain("no .claude/settings.json found");
      expect(
        observations.some(
          (o) =>
            o.includes(settingsPath) &&
            o.toLowerCase().includes("dangling symlink"),
        ) ||
          undetermined.some(
            (n) =>
              n.includes(settingsPath) &&
              n.toLowerCase().includes("dangling symlink"),
          ),
      ).toBe(true);
    });
  });

  describe("a dangling symlink at .claude/settings.local.json", () => {
    let localPath: string;

    beforeEach(() => {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      localPath = join(targetDir, ".claude", "settings.local.json");
      symlinkSync(
        join(targetDir, ".claude", "does-not-exist-local-target"),
        localPath,
      );
    });

    /**
     * `observeWiring` only ever pushes an observation about
     * `settings.local.json` when `existsOrObserve` answers `true` -- a
     * dangling symlink answers `false` (folded into "absent" by
     * `probePath`) and produces no observation and no `undetermined` note
     * at all, silently indistinguishable from a project with no such file.
     */
    it("records that settings.local.json is a dangling symlink rather than staying silent", () => {
      const undetermined: string[] = [];
      const observations = observeWiring(targetDir, manifest(), undetermined);

      expect(
        observations.some(
          (o) =>
            o.includes(localPath) &&
            o.toLowerCase().includes("dangling symlink"),
        ) ||
          undetermined.some(
            (n) =>
              n.includes(localPath) &&
              n.toLowerCase().includes("dangling symlink"),
          ),
      ).toBe(true);
    });
  });

  describe("a regular file sitting at .claude (ENOTDIR on the settings.json stat)", () => {
    let claudePath: string;

    beforeEach(() => {
      claudePath = join(targetDir, ".claude");
      writeFileSync(claudePath, "not a directory");
    });

    /**
     * `probePath`'s `ABSENT_CODES` folds `ENOTDIR` into "absent" too (it is
     * shared with the survey's own exists-probes, where that folding is
     * correct). For `observeWiring` this is the same gap `conflicts.ts`
     * already closes for `planConflicts`: a regular file blocking
     * `.claude` must be recorded in `undetermined`, consistent across both
     * modules, never silently reported as "no .claude/settings.json found".
     */
    it("records the blocked ancestor in undetermined instead of reporting 'no .claude/settings.json found'", () => {
      const undetermined: string[] = [];
      let thrown: unknown;
      let observations: string[] = [];
      try {
        observations = observeWiring(targetDir, manifest(), undetermined);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeUndefined();
      expect(observations).not.toContain("no .claude/settings.json found");
      expect(undetermined.length).toBeGreaterThan(0);
      expect(undetermined.some((n) => n.includes(claudePath))).toBe(true);
    });
  });
});

describe("the real harness-extras pack", () => {
  it("loads cleanly from the real templates/packs directory, wires no verify step and no top-level settings key (the status line lives in the statusline pack)", () => {
    const names = listPackNames();
    expect(names).toContain("harness-extras");
    const pack = loadPack("harness-extras");
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(existsSync(pack.filesDir)).toBe(true);
    // packsRootDir()'s default resolves to the real templates/packs tree.
    expect(pack.filesDir.startsWith(realPacksRoot)).toBe(true);

    expect(pack.manifest.budget).toEqual({
      agents: 0,
      skills: 0,
      hooks: 4,
      workflows: 0,
      scripts: 0,
    });
    expect(pack.manifest.requires).toBeUndefined();

    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
    // The file-budget gate and its bin/lib/report.mjs requirement moved to
    // the new quality pack -- harness-extras wires no verify step at all.
    expect(pack.manifest.wiring.verifySteps).toEqual([]);
  });

  it("no longer ships the type-design-analyzer agent or the file-budget gate -- both moved to the quality pack", () => {
    const pack = loadPack("harness-extras");
    expect(
      existsSync(
        join(pack.filesDir, ".claude", "agents", "type-design-analyzer.md"),
      ),
    ).toBe(false);
    expect(
      existsSync(join(pack.filesDir, "bin", "check-file-budget.mjs")),
    ).toBe(false);
    expect(
      existsSync(join(pack.filesDir, "bin", "file-budget-baseline.json")),
    ).toBe(false);
  });

  it("installs alone: settings.json gains $schema and hooks (all four events) but no statusLine/subagentStatusLine key, with no agent and no gate wired", () => {
    const targetDir = mkdtempSync(
      join(tmpdir(), "packs-harness-extras-alone-"),
    );
    try {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      mkdirSync(join(targetDir, ".claude", "hooks", "lib"), {
        recursive: true,
      });
      for (const name of ["agent-roster.mjs", "hook-context.mjs"]) {
        writeFileSync(join(targetDir, ".claude", "hooks", "lib", name), "");
      }
      writeFileSync(
        join(targetDir, ".claude", "settings.json"),
        JSON.stringify({ $schema: "s", hooks: {} }),
      );
      installPack(loadPack("harness-extras"), targetDir, {});
      const settings = JSON.parse(
        readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(Object.keys(settings)).toEqual(["$schema", "hooks"]);
      expect(Object.keys(settings["hooks"] as object).sort()).toEqual([
        "PreCompact",
        "PreToolUse",
        "SessionStart",
        "UserPromptSubmit",
      ]);
      expect(existsSync(join(targetDir, ".claude", "agents"))).toBe(false);
      expect(
        existsSync(join(targetDir, "bin", "lib", "verify-steps.packs.json")),
      ).toBe(false);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});

describe("the real statusline pack", () => {
  it("loads cleanly, is fresh+adopt capable, budgets two hooks and one skill, and wires exactly the statusLine top-level key", () => {
    expect(listPackNames()).toContain("statusline");
    const pack = loadPack("statusline");
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(existsSync(pack.filesDir)).toBe(true);
    expect(pack.filesDir.startsWith(realPacksRoot)).toBe(true);
    expect(pack.manifest.budget).toEqual({
      agents: 0,
      skills: 1,
      hooks: 2,
      workflows: 0,
      scripts: 0,
    });
    expect(pack.manifest.requires).toBeUndefined();

    expect(pack.manifest.wiring.settings).toEqual({});
    expect(pack.manifest.wiring.packageScripts).toEqual({});
    expect(pack.manifest.wiring.verifySteps).toEqual([]);
    const topLevel = pack.manifest.wiring.settingsTopLevel ?? {};
    expect(Object.keys(topLevel)).toEqual(["statusLine"]);
    expect(Object.hasOwn(topLevel, "subagentStatusLine")).toBe(false);
    expect(JSON.stringify(topLevel["statusLine"])).toContain(
      "$CLAUDE_PROJECT_DIR/.claude/hooks/statusline.mjs",
    );
  });

  it("ships the two status-line hook files and the subagent-rows plugin, and no subagent-statusline.mjs", () => {
    const pack = loadPack("statusline");
    for (const file of ["statusline.mjs", "statusline-layout.mjs"]) {
      expect(existsSync(join(pack.filesDir, ".claude", "hooks", file))).toBe(
        true,
      );
    }
    expect(
      existsSync(
        join(pack.filesDir, ".claude", "hooks", "subagent-statusline.mjs"),
      ),
    ).toBe(false);
    for (const rel of [
      join(".claude-plugin", "plugin.json"),
      join("hooks", "hooks.json"),
      join("hooks", "register.mjs"),
      join("hooks", "row-format.mjs"),
    ]) {
      expect(
        existsSync(
          join(pack.filesDir, ".claude", "skills", "subagent-rows", rel),
        ),
      ).toBe(true);
    }
  });

  it("installs alone: settings.json gains the statusLine key and no hook entries, with no agent and no gate wired", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-statusline-alone-"));
    try {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      writeFileSync(
        join(targetDir, ".claude", "settings.json"),
        JSON.stringify({ $schema: "s", hooks: {} }),
      );
      installPack(loadPack("statusline"), targetDir, {});
      const settings = JSON.parse(
        readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(Object.keys(settings)).toEqual(["$schema", "hooks", "statusLine"]);
      expect(settings["hooks"]).toEqual({});
      expect(existsSync(join(targetDir, ".claude", "agents"))).toBe(false);
      expect(
        existsSync(join(targetDir, "bin", "lib", "verify-steps.packs.json")),
      ).toBe(false);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});

describe("the real quality pack", () => {
  it("loads cleanly, is fresh+adopt capable, requires bin/lib/report.mjs, and wires exactly the file-budget verify step in the build group", () => {
    expect(listPackNames()).toContain("quality");
    const pack = loadPack("quality");
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(pack.manifest.requires?.paths).toEqual(["bin/lib/report.mjs"]);
    expect(pack.manifest.wiring.settings).toEqual({});
    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
    expect(pack.manifest.wiring.packageScripts).toEqual({});
    const steps = pack.manifest.wiring.verifySteps;
    expect(steps).toHaveLength(1);
    expect(steps[0]).toEqual({
      id: "file-budget",
      group: "build",
      name: "Check file budget",
      cmd: ["node", "bin/check-file-budget.mjs"],
    });
    expect(existsSync(pack.filesDir)).toBe(true);
    expect(pack.filesDir.startsWith(realPacksRoot)).toBe(true);
  });

  it("declares a budget matching its own files/ tree -- the same counting helper caps.test.ts's generic 'every templates/packs/*' check uses", () => {
    const pack = loadPack("quality");
    const actual = countPackBudget(
      pack.filesDir,
      pack.manifest.wiring.packageScripts,
    );
    expect(pack.manifest.budget).toEqual(actual);
    expect(pack.manifest.budget).toEqual({
      agents: 1,
      skills: 0,
      hooks: 0,
      workflows: 0,
      scripts: 0,
    });
  });

  it("ships the type-design-analyzer agent, the file-budget gate script and its baseline JSON, moved verbatim from harness-extras", () => {
    const pack = loadPack("quality");
    for (const relPath of [
      join(".claude", "agents", "type-design-analyzer.md"),
      join("bin", "check-file-budget.mjs"),
      join("bin", "file-budget-baseline.json"),
    ]) {
      expect(existsSync(join(pack.filesDir, relPath))).toBe(true);
    }
  });

  it("throws when bin/lib/report.mjs is missing from the target", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-quality-missing-"));
    try {
      expect(() => installPack(loadPack("quality"), targetDir, {})).toThrow(
        /requires "bin\/lib\/report\.mjs"/,
      );
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });

  it("installs alone: the agent and gate script land on disk, and the file-budget step merges into bin/lib/verify-steps.packs.json", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-quality-alone-"));
    try {
      mkdirSync(join(targetDir, "bin", "lib"), { recursive: true });
      writeFileSync(join(targetDir, "bin", "lib", "report.mjs"), "");

      installPack(loadPack("quality"), targetDir, {});

      expect(
        existsSync(
          join(targetDir, ".claude", "agents", "type-design-analyzer.md"),
        ),
      ).toBe(true);
      expect(existsSync(join(targetDir, "bin", "check-file-budget.mjs"))).toBe(
        true,
      );
      expect(
        existsSync(join(targetDir, "bin", "file-budget-baseline.json")),
      ).toBe(true);

      const stepsPath = join(
        targetDir,
        "bin",
        "lib",
        "verify-steps.packs.json",
      );
      expect(existsSync(stepsPath)).toBe(true);
      const steps = JSON.parse(readFileSync(stepsPath, "utf8")) as Array<{
        id: string;
      }>;
      expect(steps.map((step) => step.id)).toEqual(["file-budget"]);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });

  it("adopt mode stages pack.json and the files/ tree unmodified, each under an inert .staged name, under .groundwork/packs/quality/", () => {
    const groundworkDir = mkdtempSync(join(tmpdir(), "packs-quality-stage-"));
    try {
      const pack = loadPack("quality");
      const [staged] = stagePacks([pack], groundworkDir, {});

      expect(staged?.name).toBe("quality");
      expect(staged?.dir).toBe(".groundwork/packs/quality");
      expect(
        existsSync(join(groundworkDir, "packs", "quality", "pack.json.staged")),
      ).toBe(true);
      expect(
        existsSync(join(groundworkDir, "packs", "quality", "pack.json")),
      ).toBe(false);
      expect(
        existsSync(
          join(
            groundworkDir,
            "packs",
            "quality",
            "files",
            ".claude",
            "agents",
            "type-design-analyzer.md.staged",
          ),
        ),
      ).toBe(true);
      expect(
        existsSync(
          join(
            groundworkDir,
            "packs",
            "quality",
            "files",
            "bin",
            "check-file-budget.mjs.staged",
          ),
        ),
      ).toBe(true);
    } finally {
      rmSync(groundworkDir, { recursive: true, force: true });
    }
  });
});

describe("the real github pack", () => {
  it("loads cleanly and declares an empty wiring surface -- pure file drop, no hooks/settings/scripts/gate", () => {
    expect(listPackNames()).toContain("github");
    const pack = loadPack("github");
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(pack.manifest.wiring.settings).toEqual({});
    expect(pack.manifest.wiring.packageScripts).toEqual({});
    expect(pack.manifest.wiring.verifySteps).toEqual([]);
    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
    expect(existsSync(pack.filesDir)).toBe(true);
  });
});

describe("the real claude-github pack", () => {
  it("loads cleanly, is fresh+adopt capable, declares an empty wiring surface and a 0/0/0/3/0 budget", () => {
    expect(listPackNames()).toContain("claude-github");
    const pack = loadPack("claude-github");
    expect(pack.manifest.name).toBe("claude-github");
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(pack.manifest.wiring.settings).toEqual({});
    expect(pack.manifest.wiring.packageScripts).toEqual({});
    expect(pack.manifest.wiring.verifySteps).toEqual([]);
    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
    expect(pack.manifest.budget).toEqual({
      agents: 0,
      skills: 0,
      hooks: 0,
      workflows: 2,
      scripts: 0,
    });
    expect(existsSync(pack.filesDir)).toBe(true);
  });

  it("ships claude.yml and claude-pr-review.yml, which the github pack no longer carries", () => {
    const pack = loadPack("claude-github");
    const github = loadPack("github");
    for (const file of ["claude.yml", "claude-pr-review.yml"]) {
      expect(
        existsSync(join(pack.filesDir, ".github", "workflows", file)),
      ).toBe(true);
      expect(
        existsSync(join(github.filesDir, ".github", "workflows", file)),
      ).toBe(false);
    }
    expect(github.manifest.budget.workflows).toBe(0);
  });
});

describe("the real publishing pack", () => {
  it("loads cleanly, is fresh-mode only, and wires two package scripts and one build-group verify step", () => {
    expect(listPackNames()).toContain("publishing");
    const pack = loadPack("publishing");
    expect(pack.manifest.modes).toEqual(["fresh"]);
    expect(pack.manifest.wiring.settings).toEqual({});
    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
    expect(Object.keys(pack.manifest.wiring.packageScripts).sort()).toEqual([
      "changeset",
      "version:packages",
    ]);
    expect(pack.manifest.budget.scripts).toBe(2);
    // The supply-chain half (gitleaks/scorecard) has been carved out into
    // its own pack -- publishing keeps only release.yml, one CI workflow.
    expect(pack.manifest.budget.workflows).toBe(1);

    const steps = pack.manifest.wiring.verifySteps;
    expect(steps.map((step) => step.id)).toEqual(["dts-deps"]);
    expect(steps[0]?.group).toBe("build");

    expect(existsSync(pack.filesDir)).toBe(true);
  });

  it("no longer ships the supply-chain half -- gitleaks.yml, scorecard.yml and .gitleaks.toml moved to the supply-chain pack", () => {
    const pack = loadPack("publishing");
    expect(
      existsSync(join(pack.filesDir, ".github", "workflows", "gitleaks.yml")),
    ).toBe(false);
    expect(
      existsSync(join(pack.filesDir, ".github", "workflows", "scorecard.yml")),
    ).toBe(false);
    expect(existsSync(join(pack.filesDir, ".gitleaks.toml"))).toBe(false);
  });

  it("no longer ships the license-header gate or REUSE.toml -- they moved to the licensing pack", () => {
    const pack = loadPack("publishing");
    expect(
      existsSync(join(pack.filesDir, "bin", "check-license-headers.mjs")),
    ).toBe(false);
    expect(existsSync(join(pack.filesDir, "REUSE.toml"))).toBe(false);
  });

  it("installs alone: package.json gains both scripts, verify-steps.packs.json gains only the dts-deps step", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-publishing-alone-"));
    try {
      writeFileSync(
        join(targetDir, "package.json"),
        JSON.stringify({ name: "x", scripts: {} }),
      );
      installPack(loadPack("publishing"), targetDir, {});

      const pkg = JSON.parse(
        readFileSync(join(targetDir, "package.json"), "utf8"),
      ) as { scripts: Record<string, string> };
      expect(Object.keys(pkg.scripts).sort()).toEqual([
        "changeset",
        "version:packages",
      ]);

      const stepsPath = join(
        targetDir,
        "bin",
        "lib",
        "verify-steps.packs.json",
      );
      expect(existsSync(stepsPath)).toBe(true);
      const steps = JSON.parse(readFileSync(stepsPath, "utf8")) as Array<{
        id: string;
      }>;
      expect(steps.map((step) => step.id)).toEqual(["dts-deps"]);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});

describe("the real licensing pack", () => {
  it("loads cleanly, is fresh-mode only (not adopt-capable), has a zero budget and no scripts or settings", () => {
    expect(listPackNames()).toContain("licensing");
    const pack = loadPack("licensing");
    expect(pack.manifest.name).toBe("licensing");
    expect(pack.manifest.modes).toEqual(["fresh"]);
    expect(pack.manifest.wiring.settings).toEqual({});
    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
    expect(pack.manifest.wiring.packageScripts).toEqual({});
    expect(pack.manifest.budget).toEqual({
      agents: 0,
      skills: 0,
      hooks: 0,
      workflows: 0,
      scripts: 0,
    });
    expect(existsSync(pack.filesDir)).toBe(true);
  });

  it("wires exactly one lint-group verify step, license-headers", () => {
    const steps = loadPack("licensing").manifest.wiring.verifySteps;
    expect(steps).toHaveLength(1);
    expect(steps[0]?.id).toBe("license-headers");
    expect(steps[0]?.group).toBe("lint");
    expect(steps[0]?.cmd).toEqual(["node", "bin/check-license-headers.mjs"]);
  });

  it("ships the gate script and REUSE.toml, and nothing of the release pipeline", () => {
    const pack = loadPack("licensing");
    expect(
      existsSync(join(pack.filesDir, "bin", "check-license-headers.mjs")),
    ).toBe(true);
    expect(existsSync(join(pack.filesDir, "REUSE.toml"))).toBe(true);
    expect(
      existsSync(join(pack.filesDir, ".github", "workflows", "release.yml")),
    ).toBe(false);
    expect(existsSync(join(pack.filesDir, ".changeset"))).toBe(false);
  });

  it("installs alone: package.json scripts untouched, verify-steps.packs.json gains only license-headers", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-licensing-alone-"));
    try {
      writeFileSync(
        join(targetDir, "package.json"),
        JSON.stringify({ name: "x", scripts: {} }),
      );
      installPack(loadPack("licensing"), targetDir, {});

      const pkg = JSON.parse(
        readFileSync(join(targetDir, "package.json"), "utf8"),
      ) as { scripts: Record<string, string> };
      expect(pkg.scripts).toEqual({});

      const steps = JSON.parse(
        readFileSync(
          join(targetDir, "bin", "lib", "verify-steps.packs.json"),
          "utf8",
        ),
      ) as Array<{ id: string; group: string }>;
      expect(steps.map((step) => [step.id, step.group])).toEqual([
        ["license-headers", "lint"],
      ]);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});

describe("the real supply-chain pack", () => {
  it("loads cleanly, is fresh+adopt capable, declares an empty wiring surface and a 0/0/0/3/0 budget matching its own files/ tree", () => {
    expect(listPackNames()).toContain("supply-chain");
    const pack = loadPack("supply-chain");
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(pack.manifest.requires).toBeUndefined();
    expect(pack.manifest.wiring.settings).toEqual({});
    expect(pack.manifest.wiring.settingsTopLevel).toBeUndefined();
    expect(pack.manifest.wiring.packageScripts).toEqual({});
    expect(pack.manifest.wiring.verifySteps).toEqual([]);
    expect(pack.manifest.budget).toEqual({
      agents: 0,
      skills: 0,
      hooks: 0,
      workflows: 3,
      scripts: 0,
    });
    expect(existsSync(pack.filesDir)).toBe(true);
    expect(pack.filesDir.startsWith(realPacksRoot)).toBe(true);

    // The declared budget must match what the pack's own files/ tree
    // actually contains -- the same counting helper
    // packages/cli/tests/caps.test.ts's generic "every templates/packs/*"
    // check uses.
    const actual = countPackBudget(
      pack.filesDir,
      pack.manifest.wiring.packageScripts,
    );
    expect(pack.manifest.budget).toEqual(actual);
  });

  it("ships exactly the three workflows plus .gitleaks.toml, and no workflow carries a __PROJECT_NAME__ token or an SPDX header (moved verbatim from publishing except the leading header lines, which would stay literal in adopt mode)", () => {
    const pack = loadPack("supply-chain");
    const gitleaksPath = join(
      pack.filesDir,
      ".github",
      "workflows",
      "gitleaks.yml",
    );
    const scorecardPath = join(
      pack.filesDir,
      ".github",
      "workflows",
      "scorecard.yml",
    );
    const osvScannerPath = join(
      pack.filesDir,
      ".github",
      "workflows",
      "osv-scanner.yml",
    );
    const gitleaksTomlPath = join(pack.filesDir, ".gitleaks.toml");

    for (const path of [
      gitleaksPath,
      scorecardPath,
      osvScannerPath,
      gitleaksTomlPath,
    ]) {
      expect(existsSync(path)).toBe(true);
    }
    expect(
      readdirSync(join(pack.filesDir, ".github", "workflows")).sort(),
    ).toEqual(["gitleaks.yml", "osv-scanner.yml", "scorecard.yml"]);
    expect(readdirSync(pack.filesDir).sort()).toEqual([
      ".github",
      ".gitleaks.toml",
    ]);

    for (const path of [gitleaksPath, scorecardPath, osvScannerPath]) {
      const content = readFileSync(path, "utf8");
      expect(content).not.toContain("__PROJECT_NAME__");
      expect(content).not.toMatch(/^# SPDX-FileCopyrightText:/mu);
      expect(content).not.toMatch(/^# SPDX-License-Identifier:/mu);
    }
  });

  it("installs alone: all three workflows and .gitleaks.toml land on disk byte-identical to their pack source, and settings.json/verify-steps.packs.json stay untouched -- a pure file drop", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-supply-chain-alone-"));
    try {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      writeFileSync(
        join(targetDir, ".claude", "settings.json"),
        JSON.stringify({ hooks: {} }),
      );

      const pack = loadPack("supply-chain");
      installPack(pack, targetDir, {});

      const relPaths = [
        join(".github", "workflows", "gitleaks.yml"),
        join(".github", "workflows", "scorecard.yml"),
        join(".github", "workflows", "osv-scanner.yml"),
        ".gitleaks.toml",
      ];
      for (const relPath of relPaths) {
        const emittedPath = join(targetDir, relPath);
        expect(existsSync(emittedPath)).toBe(true);
        expect(readFileSync(emittedPath, "utf8")).toBe(
          readFileSync(join(pack.filesDir, relPath), "utf8"),
        );
      }

      const settings = JSON.parse(
        readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(settings).toEqual({ hooks: {} });
      expect(
        existsSync(join(targetDir, "bin", "lib", "verify-steps.packs.json")),
      ).toBe(false);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });

  it("adopt mode stages pack.json and the files/ tree unmodified, each under an inert .staged name, under .groundwork/packs/supply-chain/", () => {
    const groundworkDir = mkdtempSync(
      join(tmpdir(), "packs-supply-chain-stage-"),
    );
    try {
      const pack = loadPack("supply-chain");
      const [staged] = stagePacks([pack], groundworkDir, {});

      expect(staged?.name).toBe("supply-chain");
      expect(staged?.dir).toBe(".groundwork/packs/supply-chain");
      expect(
        existsSync(
          join(groundworkDir, "packs", "supply-chain", "pack.json.staged"),
        ),
      ).toBe(true);
      expect(
        existsSync(join(groundworkDir, "packs", "supply-chain", "pack.json")),
      ).toBe(false);
      expect(
        existsSync(
          join(
            groundworkDir,
            "packs",
            "supply-chain",
            "files",
            ".github",
            "workflows",
            "gitleaks.yml.staged",
          ),
        ),
      ).toBe(true);
      expect(
        existsSync(
          join(
            groundworkDir,
            "packs",
            "supply-chain",
            "files",
            ".github",
            "workflows",
            "osv-scanner.yml.staged",
          ),
        ),
      ).toBe(true);
      expect(
        existsSync(
          join(
            groundworkDir,
            "packs",
            "supply-chain",
            "files",
            ".gitleaks.toml.staged",
          ),
        ),
      ).toBe(true);
    } finally {
      rmSync(groundworkDir, { recursive: true, force: true });
    }
  });
});

describe("the real worktrees pack", () => {
  it("loads cleanly with modes fresh+adopt, a 0/1/3/0/0 budget, and a requires.paths dependency on .claude/hooks/lib/protected-paths.mjs", () => {
    expect(listPackNames()).toContain("worktrees");
    const pack = loadPack("worktrees");
    expect(pack.manifest.modes).toEqual(["fresh", "adopt"]);
    expect(pack.manifest.budget).toEqual({
      agents: 0,
      skills: 1,
      hooks: 3,
      workflows: 0,
      scripts: 0,
    });
    expect(pack.manifest.requires?.paths).toEqual([
      ".claude/hooks/lib/protected-paths.mjs",
    ]);
    expect(existsSync(pack.filesDir)).toBe(true);
    expect(pack.filesDir.startsWith(realPacksRoot)).toBe(true);
  });

  it("wires repair-core-bare.mjs under both SessionStart[startup|resume] and PostToolUse[EnterWorktree|ExitWorktree|Agent]", () => {
    const pack = loadPack("worktrees");
    const settings = pack.manifest.wiring.settings;
    const sessionStart = settings["SessionStart"] ?? [];
    expect(
      sessionStart.some(
        (entry) =>
          entry.matcher === "startup|resume" &&
          entry.hooks.some((h) => hookRuns(h, "repair-core-bare.mjs")),
      ),
    ).toBe(true);
    const postToolUse = settings["PostToolUse"] ?? [];
    expect(
      postToolUse.some(
        (entry) =>
          entry.matcher === "EnterWorktree|ExitWorktree|Agent" &&
          entry.hooks.some((h) => hookRuns(h, "repair-core-bare.mjs")),
      ),
    ).toBe(true);
  });

  it("installs alone: settings.json gains a SessionStart[startup|resume] entry and a PreToolUse[Write|Edit] entry, and all three hooks, the skill and .worktreeinclude land on disk", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-worktrees-alone-"));
    try {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      mkdirSync(join(targetDir, ".claude", "hooks", "lib"), {
        recursive: true,
      });
      writeFileSync(
        join(targetDir, ".claude", "hooks", "lib", "protected-paths.mjs"),
        "",
      );
      writeFileSync(
        join(targetDir, ".claude", "settings.json"),
        JSON.stringify({ hooks: {} }),
      );

      installPack(loadPack("worktrees"), targetDir, {});

      const settings = JSON.parse(
        readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
      ) as {
        hooks: Record<
          string,
          { matcher?: string; hooks: { command: string }[] }[]
        >;
      };
      expect(settings.hooks["SessionStart"]).toHaveLength(1);
      expect(settings.hooks["SessionStart"]?.[0]?.matcher).toBe(
        "startup|resume",
      );
      expect(settings.hooks["PreToolUse"]).toHaveLength(1);
      expect(settings.hooks["PreToolUse"]?.[0]?.matcher).toBe("Write|Edit");

      expect(
        existsSync(
          join(targetDir, ".claude", "hooks", "guard-worktree-only.mjs"),
        ),
      ).toBe(true);
      expect(
        existsSync(
          join(targetDir, ".claude", "hooks", "ensure-worktree-deps.mjs"),
        ),
      ).toBe(true);
      expect(
        existsSync(join(targetDir, ".claude", "hooks", "repair-core-bare.mjs")),
      ).toBe(true);
      expect(
        existsSync(
          join(
            targetDir,
            ".claude",
            "skills",
            "working-in-worktrees",
            "SKILL.md",
          ),
        ),
      ).toBe(true);
      expect(existsSync(join(targetDir, ".worktreeinclude"))).toBe(true);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });

  it("co-installs alongside harness-extras without a merge collision: both add a DIFFERENT-matcher SessionStart entry, ending up as two separate array entries", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "packs-worktrees-coinstall-"));
    try {
      mkdirSync(join(targetDir, ".claude"), { recursive: true });
      mkdirSync(join(targetDir, ".claude", "hooks", "lib"), {
        recursive: true,
      });
      // harness-extras's and worktrees's own requires.paths dependencies.
      for (const name of [
        "agent-roster.mjs",
        "hook-context.mjs",
        "protected-paths.mjs",
      ]) {
        writeFileSync(join(targetDir, ".claude", "hooks", "lib", name), "");
      }
      writeFileSync(
        join(targetDir, ".claude", "settings.json"),
        JSON.stringify({ $schema: "s", hooks: {} }),
      );

      installPack(loadPack("harness-extras"), targetDir, {});
      installPack(loadPack("worktrees"), targetDir, {});

      const settings = JSON.parse(
        readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
      ) as {
        hooks: Record<
          string,
          { matcher?: string; hooks: { command: string }[] }[]
        >;
      };
      const sessionStart = settings.hooks["SessionStart"] ?? [];
      expect(sessionStart).toHaveLength(2);
      const matchers = sessionStart.map((entry) => entry.matcher).sort();
      expect(matchers).toEqual(["compact|resume|startup", "startup|resume"]);
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});

describe("ts-advisor retirement", () => {
  // ts-advisor was retired: its recommending-ts-tooling skill merged into
  // templates/core's own baseline typescript-guidance skill as a third
  // mode ("gaps"), so the pack itself must no longer be installable.
  it("no longer appears in listPackNames()", () => {
    expect(listPackNames()).not.toContain("ts-advisor");
  });

  it("loadPack throws, naming ts-advisor as an unknown pack", () => {
    expect(() => loadPack("ts-advisor")).toThrow(/unknown pack "ts-advisor"/);
  });
});

describe("cross-pack and pack/templates-core path collisions", () => {
  it("emits no path collision between any two real packs, nor between a pack and templates/core", () => {
    const owners = new Map<string, string>();
    const coreDir = join(here, "..", "..", "..", "templates", "core");
    const coreUndetermined: string[] = [];
    for (const entry of walkBounded(coreDir, 30, coreUndetermined)) {
      if (entry.isDirectory) continue;
      owners.set(entry.relPath, "templates/core");
    }
    // A real, checked-in tree has nothing unreadable to report.
    expect(coreUndetermined).toEqual([]);

    const packNames = listPackNames();
    expect(packNames.length).toBeGreaterThan(0);
    for (const name of packNames) {
      const pack = loadPack(name);
      const packUndetermined: string[] = [];
      for (const entry of walkBounded(pack.filesDir, 30, packUndetermined)) {
        if (entry.isDirectory) continue;
        const owner = owners.get(entry.relPath);
        expect(
          owner,
          `"${entry.relPath}" is emitted by both "${name}" and "${String(owner)}"`,
        ).toBeUndefined();
        owners.set(entry.relPath, name);
      }
      expect(packUndetermined).toEqual([]);
    }
  });
});

describe("every shipped pack's summary", () => {
  const names = listPackNames();

  it("ships the twelve documented packs", () => {
    expect(names).toEqual([
      "claude-github",
      "devcontainer",
      "frontend",
      "github",
      "harness-extras",
      "licensing",
      "publishing",
      "quality",
      "service",
      "statusline",
      "supply-chain",
      "worktrees",
    ]);
  });

  it.each(names)(
    "%s has a non-blank, single-line summary of at most 60 characters",
    (name) => {
      const { summary } = loadPack(name).manifest;
      expect(typeof summary).toBe("string");
      expect(summary.trim()).not.toBe("");
      expect(summary).not.toMatch(/[\r\n]/);
      expect(summary.length).toBeLessThanOrEqual(60);
    },
  );

  it("gives every pack a different summary", () => {
    const summaries = names.map((name) => loadPack(name).manifest.summary);
    expect(new Set(summaries).size).toBe(names.length);
  });
});

describe("summary is display-only: it never reaches the canonical manifest text or its hash", () => {
  const base = (): PackManifest => ({
    schemaVersion: 1,
    name: "demo",
    description: "a test pack",
    summary: "first summary",
    modes: ["fresh", "adopt"],
    budget: { agents: 0, skills: 0, hooks: 0, workflows: 0, scripts: 0 },
    requires: undefined,
    wiring: { settings: {}, packageScripts: {}, verifySteps: [] },
    adoptNotes: undefined,
  });

  it("serializePackManifest has no summary key", () => {
    const text = serializePackManifest(base());
    expect(text).toBeDefined();
    expect(text).not.toContain("summary");
    expect(
      JSON.parse(text ?? "") as Record<string, unknown>,
    ).not.toHaveProperty("summary");
  });

  it("serializePackManifest is otherwise unchanged: the same keys in the same order, 2-space JSON and a trailing newline", () => {
    const { summary: _summary, ...withoutSummary } = base();
    expect(serializePackManifest(base())).toBe(
      `${JSON.stringify(withoutSummary, null, 2)}\n`,
    );
  });

  it("packManifestSha256 is identical for two manifests that differ only in summary", () => {
    expect(packManifestSha256({ ...base(), summary: "another summary" })).toBe(
      packManifestSha256(base()),
    );
  });

  it.each(listPackNames())(
    "the shipped %s pack's hash and text ignore its summary",
    (name) => {
      const { manifest } = loadPack(name);
      const edited = { ...manifest, summary: "a different summary" };
      expect(packManifestSha256(edited)).toBe(packManifestSha256(manifest));
      expect(serializePackManifest(edited)).toBe(
        serializePackManifest(manifest),
      );
      expect(serializePackManifest(manifest)).not.toContain('"summary"');
    },
  );
});
