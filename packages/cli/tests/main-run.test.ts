// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Covers main()'s own body (parseArgs and templatesCoreDir are covered
 * separately in main.test.ts). git.js and plugin.js are mocked so this
 * exercises real emitTemplate()/surveyProject()/planConflicts() against a
 * real temp directory without spawning real git/pnpm processes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  symlinkSync,
  lstatSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CUSTOMIZE_SKILL_FILE_NAMES } from "../src/customize-paths.js";
import { chmodIneffective } from "./chmod-ineffective.js";
import { emitTemplate } from "../src/emit.js";
import {
  installPack,
  listPackNames,
  loadPack,
  packManifestSha256,
} from "../src/packs.js";
import { resolveCliVersion } from "../src/inventory.js";
import type { Inventory } from "../src/inventory.js";
import type * as InventoryModule from "../src/inventory.js";
import type * as ReportModule from "../src/report.js";
import type { StagedPack, StagedPackFile } from "../src/pack-stage.js";
import type { InstallPluginResult } from "../src/plugin.js";

const gitInitMock = vi.fn();
const runInstallMock = vi.fn();
/** Pre-seeds the skill payload on disk, as a prior run would have left it. */
function seedSkillPayload(dir: string): void {
  for (const name of CUSTOMIZE_SKILL_FILE_NAMES) {
    const abs = join(dir, ".claude", "skills", "customize", name);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, `payload ${name}\n`);
  }
}

/** Behaves like the real installer: really writes every payload file. */
function installRealisticSkill(dir: string = ""): InstallPluginResult {
  seedSkillPayload(dir);
  return {
    filesWritten: CUSTOMIZE_SKILL_FILE_NAMES.map((name) =>
      join(".claude", "skills", "customize", name),
    ),
  };
}

const installCustomizeSkillMock = vi.fn(installRealisticSkill);
const installCustomizeSkillGuardedMock = vi.fn(() => ({
  filesWritten: [],
  location: "claude" as const,
}));

vi.mock("../src/git.js", () => ({
  gitInit: gitInitMock,
  runInstall: runInstallMock,
}));
vi.mock("../src/plugin.js", () => ({
  installCustomizeSkill: installCustomizeSkillMock,
  installCustomizeSkillGuarded: installCustomizeSkillGuardedMock,
}));

// Records the relative call order of renderReport (whose string result main()
// writes to adoption-report.md immediately after calling it) and
// writeInventory (which writes inventory.json itself, last) -- a proxy for
// the write-order contract (report before inventory) that doesn't require
// redefining a non-configurable node:fs ESM export.
const { writeOrderMock } = vi.hoisted(() => ({ writeOrderMock: vi.fn() }));

vi.mock("../src/report.js", async (importOriginal) => {
  const actual = await importOriginal<typeof ReportModule>();
  return {
    ...actual,
    renderReport: (...args: Parameters<typeof actual.renderReport>) => {
      writeOrderMock("report");
      return actual.renderReport(...args);
    },
  };
});
vi.mock("../src/inventory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof InventoryModule>();
  return {
    ...actual,
    writeInventory: (...args: Parameters<typeof actual.writeInventory>) => {
      writeOrderMock("inventory");
      return actual.writeInventory(...args);
    },
  };
});

const { main, CliUsageError, templatesCoreDir } =
  await import("../src/main.js");

describe("main", () => {
  let targetDir: string;

  beforeEach(() => {
    targetDir = mkdtempSync(join(tmpdir(), "main-run-"));
    gitInitMock.mockClear();
    runInstallMock.mockClear();
    installCustomizeSkillMock.mockClear();
    installCustomizeSkillGuardedMock.mockClear();
  });

  afterEach(() => {
    rmSync(targetDir, { recursive: true, force: true });
  });

  describe("fresh mode", () => {
    it("emits the template, installs the skill, inits git, and installs deps by default", () => {
      // main() targets an empty subdirectory it creates itself.
      const emptyTarget = join(targetDir, "sub");

      main([emptyTarget, "--name", "widgets"]);

      expect(existsSync(join(emptyTarget, "package.json"))).toBe(true);
      expect(installCustomizeSkillMock).toHaveBeenCalledWith(emptyTarget);
      expect(gitInitMock).toHaveBeenCalledWith(emptyTarget);
      expect(runInstallMock).toHaveBeenCalledWith(emptyTarget);
    });

    it("skips the install step when --skip-install is passed", () => {
      const emptyTarget = join(targetDir, "sub2");

      main([emptyTarget, "--skip-install"]);

      expect(gitInitMock).toHaveBeenCalledWith(emptyTarget);
      expect(runInstallMock).not.toHaveBeenCalled();
    });

    it("throws rather than overwrite a non-empty directory without --force", () => {
      mkdirSync(join(targetDir, "occupied"));
      writeFileSync(join(targetDir, "occupied", "existing.txt"), "hi");

      expect(() => main([join(targetDir, "occupied")])).toThrow(
        /already exists and is not empty/,
      );
      expect(gitInitMock).not.toHaveBeenCalled();
    });

    it("proceeds into a non-empty directory when --force is passed", () => {
      mkdirSync(join(targetDir, "occupied2"));
      writeFileSync(join(targetDir, "occupied2", "existing.txt"), "hi");

      main([join(targetDir, "occupied2"), "--skip-install", "--force"]);

      expect(gitInitMock).toHaveBeenCalled();
    });

    it("forces fresh mode even on a directory with a package.json, via --fresh", () => {
      const freshForced = join(targetDir, "sub3");
      mkdirSync(freshForced);
      writeFileSync(join(freshForced, "package.json"), "{}");

      main([freshForced, "--skip-install", "--force", "--fresh"]);

      expect(gitInitMock).toHaveBeenCalled();
      expect(installCustomizeSkillGuardedMock).not.toHaveBeenCalled();
    });

    it("prints 'the /customize skill was already up to date' when installCustomizeSkill reports a no-op (filesWritten: [])", () => {
      const emptyTarget = join(targetDir, "sub-noop");
      // A real no-op happens only when the payload is already on disk.
      seedSkillPayload(emptyTarget);
      installCustomizeSkillMock.mockReturnValueOnce({ filesWritten: [] });
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);

      main([emptyTarget, "--skip-install", "--force", "--fresh"]);

      expect(logSpy).toHaveBeenCalledWith(
        "the /customize skill was already up to date",
      );
      logSpy.mockRestore();
    });

    it("prints 'installed the /customize skill (N files)' when installCustomizeSkill actually wrote files", () => {
      const emptyTarget = join(targetDir, "sub-installed");
      const skillFiles = [
        join(".claude", "skills", "customize", "SKILL.md"),
        join(".claude", "skills", "customize", "kind-facet-map.ts"),
      ];
      // The recording step reads every reported file back, so really write them.
      installCustomizeSkillMock.mockImplementationOnce((dir: string = "") => {
        for (const rel of skillFiles) {
          mkdirSync(dirname(join(dir, rel)), { recursive: true });
          writeFileSync(join(dir, rel), "skill\n");
        }
        return { filesWritten: skillFiles };
      });
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);

      main([emptyTarget, "--skip-install"]);

      expect(logSpy).toHaveBeenCalledWith(
        "installed the /customize skill (2 files)",
      );
      logSpy.mockRestore();
    });

    it("records the skill payload already on disk when the installer reports a no-op", () => {
      const target = join(targetDir, "rerun");
      const skillDir = join(".claude", "skills", "customize");
      const payload = CUSTOMIZE_SKILL_FILE_NAMES.map((name) =>
        [".claude", "skills", "customize", name].join("/"),
      );
      mkdirSync(join(target, skillDir), { recursive: true });
      for (const rel of payload) {
        writeFileSync(join(target, rel), `payload ${rel}\n`);
      }
      installCustomizeSkillMock.mockReturnValueOnce({ filesWritten: [] });
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);

      try {
        main([target, "--skip-install", "--force", "--fresh"]);
      } finally {
        logSpy.mockRestore();
      }

      const lock = JSON.parse(
        readFileSync(
          join(target, ".groundwork", "groundwork.lock.json"),
          "utf8",
        ),
      ) as { files: { path: string; source: string }[] };
      const skillEntries = lock.files
        .filter((f) => f.source === "skill")
        .map((f) => f.path)
        .sort();
      expect(skillEntries).toEqual([...payload].sort());
      for (const rel of payload) {
        expect(
          readFileSync(
            join(target, ".groundwork", "base", `${rel}.base`),
            "utf8",
          ),
        ).toBe(`payload ${rel}\n`);
      }
    });

    it.each([
      ["invalid JSON", "{not json"],
      ["a wrong schema version", '{"schemaVersion":2,"packs":[]}'],
    ])(
      "refuses an existing ledger with %s and leaves the target untouched",
      (_label, text) => {
        const target = join(targetDir, "bad-ledger");
        mkdirSync(join(target, ".groundwork"), { recursive: true });
        writeFileSync(
          join(target, ".groundwork", "installed-packs.json"),
          text,
        );
        const snapshot = (): string[] =>
          readdirSync(target, { recursive: true }).map(String).sort();
        const before = snapshot();

        expect(() =>
          main([target, "--skip-install", "--force", "--fresh"]),
        ).toThrow(/installed-packs\.json.*not a valid ledger/s);

        expect(snapshot()).toEqual(before);
        expect(
          readFileSync(
            join(target, ".groundwork", "installed-packs.json"),
            "utf8",
          ),
        ).toBe(text);
        expect(gitInitMock).not.toHaveBeenCalled();
      },
    );

    describe("fails early, before writing anything", () => {
      it.each([
        ["an unknown pack", "no-such-pack", /unknown pack "no-such-pack"/],
      ])(
        "rejects %s as a usage error and leaves the target untouched",
        (_l, pack, re) => {
          const target = join(targetDir, "never-written");

          expect(() => main([target, "--pack", pack])).toThrow(CliUsageError);
          expect(() => main([target, "--pack", pack])).toThrow(re);
          expect(existsSync(target)).toBe(false);
          expect(gitInitMock).not.toHaveBeenCalled();
        },
      );

      it("names the available packs when an unknown pack is requested", () => {
        const target = join(targetDir, "never-written-unknown");

        let thrown: unknown;
        try {
          main([target, "--pack", "no-such-pack"]);
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toBeInstanceOf(CliUsageError);
        expect((thrown as Error).message).toMatch(/available:/);
        expect((thrown as Error).message).toMatch(/harness-extras/);
      });

      it("leaves an existing empty target empty when a later --pack is bad", () => {
        const target = join(targetDir, "empty-existing");
        mkdirSync(target);

        expect(() =>
          main([target, "--pack", "harness-extras", "--pack", "nope"]),
        ).toThrow(CliUsageError);
        expect(readdirSync(target)).toEqual([]);
      });

      it("[GAP 1] refuses fresh mode (with --force) when a real directory sits where the baseline's tsconfig.json file is needed, writing nothing beyond what was already there", () => {
        const occupied = join(targetDir, "occupied-dir-conflict");
        mkdirSync(occupied);
        writeFileSync(join(occupied, "existing.txt"), "hi");
        // The real baseline (templatesCoreDir()) has a root-level
        // tsconfig.json file; pre-occupy that destination with a directory.
        expect(existsSync(join(templatesCoreDir(), "tsconfig.json"))).toBe(
          true,
        );
        mkdirSync(join(occupied, "tsconfig.json"));

        let thrown: unknown;
        try {
          main([occupied, "--skip-install", "--force"]);
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toContain(
          join(occupied, "tsconfig.json"),
        );
        expect(existsSync(join(occupied, "package.json"))).toBe(false);
        expect(gitInitMock).not.toHaveBeenCalled();
        // The pre-existing directory conflict itself is left exactly as found.
        expect(lstatSync(join(occupied, "tsconfig.json")).isDirectory()).toBe(
          true,
        );
      });

      it("rejects Windows in fresh mode with a plain Error (exit 1), before writing anything", () => {
        const target = join(targetDir, "win");
        let thrown: unknown;
        try {
          main([target], "win32");
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).not.toBeInstanceOf(CliUsageError);
        expect((thrown as Error).message).toMatch(
          /Windows is not supported yet \(Linux and macOS only\)/,
        );
        expect(existsSync(target)).toBe(false);
      });

      it.each([["--help"], ["--version"], ["--list-packs"]])(
        "still allows %s on Windows",
        (flag) => {
          const log = vi.spyOn(console, "log").mockImplementation(() => {});
          try {
            expect(() => main([flag], "win32")).not.toThrow();
            expect(log).toHaveBeenCalled();
          } finally {
            log.mockRestore();
          }
        },
      );

      it("still allows adopt mode on Windows", () => {
        const projectDir = join(targetDir, "win-adopt");
        mkdirSync(projectDir);
        writeFileSync(
          join(projectDir, "package.json"),
          JSON.stringify({ name: "acme", type: "module" }),
        );

        main([projectDir], "win32");

        expect(
          existsSync(join(projectDir, ".groundwork", "inventory.json")),
        ).toBe(true);
      });
    });

    describe("when git init fails", () => {
      it("chains the cause and says the project was written and what to run", () => {
        const target = join(targetDir, "git-fails");
        const cause = new Error("git: command not found");
        gitInitMock.mockImplementationOnce(() => {
          throw cause;
        });
        vi.spyOn(console, "log").mockImplementation(() => {});
        let thrown: unknown;
        try {
          main([target]);
        } catch (error) {
          thrown = error;
        } finally {
          vi.restoreAllMocks();
        }

        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).not.toBeInstanceOf(CliUsageError);
        expect((thrown as Error).cause).toBe(cause);
        expect((thrown as Error).message).toMatch(/project was written/);
        expect((thrown as Error).message).toMatch(/git init/);
        expect(existsSync(join(target, "package.json"))).toBe(true);
        expect(runInstallMock).not.toHaveBeenCalled();
      });
    });

    describe("when the /customize skill install fails", () => {
      /**
       * [item 4] The re-run instruction must be concrete enough to actually
       * act on: name the exact flags to re-add (`--fresh --force`) and say
       * to keep the original invocation's own flags (`--name`/`--pack`/
       * `--skip-install`) rather than silently dropping them on the retry.
       * Shared by both tests below; the `--skip-install` wording itself
       * differs per test, see each.
       */
      function expectReRunGuidance(message: string): void {
        expect(message).toContain(
          "re-run with --fresh --force (plus your original --name/--pack/--skip-install)",
        );
        expect(message).toContain("a plain re-run adopts it");
        // [S3] main.ts's own top-level message is the ONLY place that states
        // the "--fresh --force" instruction for a fresh-mode install
        // failure -- it never interpolates the plugin's own cause.message
        // into its text, so this count must stay at exactly one regardless
        // of what the (here, mocked) cause says.
        const occurrences = (message.match(/--fresh --force/g) ?? []).length;
        expect(occurrences).toBe(1);
      }

      it("without --skip-install: says pnpm install did not run, and how to re-run keeping the same flags, chaining the cause", () => {
        const target = join(targetDir, "skill-install-fails");
        const cause = new Error("simulated /customize skill install failure");
        installCustomizeSkillMock.mockImplementationOnce(() => {
          throw cause;
        });
        vi.spyOn(console, "log").mockImplementation(() => {});
        let thrown: unknown;
        try {
          main([target]);
        } catch (error) {
          thrown = error;
        } finally {
          vi.restoreAllMocks();
        }

        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).not.toBeInstanceOf(CliUsageError);
        expect((thrown as Error).cause).toBe(cause);
        const message = (thrown as Error).message;
        expect(message).toContain("was written to");
        expect(message).toContain(target);
        expect(message).toContain("git init");
        expect(message).toContain("pnpm install did not run");
        expectReRunGuidance(message);

        // The template itself was written; neither git nor the dependency
        // install ran.
        expect(existsSync(join(target, "package.json"))).toBe(true);
        expect(gitInitMock).not.toHaveBeenCalled();
        expect(runInstallMock).not.toHaveBeenCalled();
      });

      it("with --skip-install: does not claim pnpm install did not run (it was never going to), but still says how to re-run", () => {
        const target = join(targetDir, "skill-install-fails-skip-install");
        const cause = new Error("simulated /customize skill install failure");
        installCustomizeSkillMock.mockImplementationOnce(() => {
          throw cause;
        });
        vi.spyOn(console, "log").mockImplementation(() => {});
        let thrown: unknown;
        try {
          main([target, "--skip-install"]);
        } catch (error) {
          thrown = error;
        } finally {
          vi.restoreAllMocks();
        }

        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).not.toBeInstanceOf(CliUsageError);
        expect((thrown as Error).cause).toBe(cause);
        const message = (thrown as Error).message;
        expect(message).toContain("was written to");
        expect(message).toContain(target);
        expect(message).toContain("git init");
        // --skip-install means pnpm install was never going to run this
        // invocation at all -- the failure did not "skip" it, and must not
        // claim it did.
        expect(message).not.toContain("pnpm install did not run");
        expect(message.toLowerCase()).not.toMatch(
          /pnpm install (?:was )?skipped/,
        );
        expectReRunGuidance(message);

        expect(existsSync(join(target, "package.json"))).toBe(true);
        expect(gitInitMock).not.toHaveBeenCalled();
        expect(runInstallMock).not.toHaveBeenCalled();
      });
    });

    describe("when the dependency install fails", () => {
      function runFailing(
        target: string,
        failure: Error,
      ): { thrown: unknown; logs: string[]; errs: string[] } {
        runInstallMock.mockImplementationOnce(() => {
          throw failure;
        });
        const logs: string[] = [];
        const errs: string[] = [];
        vi.spyOn(console, "log").mockImplementation((m: unknown) => {
          logs.push(String(m));
        });
        vi.spyOn(console, "error").mockImplementation((m: unknown) => {
          errs.push(String(m));
        });
        let thrown: unknown;
        try {
          main([target]);
        } catch (error) {
          thrown = error;
        } finally {
          vi.restoreAllMocks();
        }
        return { thrown, logs, errs };
      }

      it("chains the cause, prints no ready banner, and gives one explanation via the thrown error", () => {
        const target = join(targetDir, "install-fails");
        const cause = Object.assign(new Error("Command failed: pnpm install"), {
          status: 1,
          signal: null,
        });
        const { thrown, logs, errs } = runFailing(target, cause);

        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).not.toBeInstanceOf(CliUsageError);
        expect((thrown as Error).cause).toBe(cause);
        const message = (thrown as Error).message;
        expect(message).toMatch(/exit status 1/);
        expect(message).toMatch(/project was written/);
        expect(message).toMatch(/run `pnpm install`/);
        expect(errs).toEqual([]);
        expect(logs.join("\n")).not.toMatch(/is ready at/);
        expect(logs.join("\n")).toMatch(
          /written to .*but dependencies are not installed/,
        );
        expect(existsSync(join(target, "package.json"))).toBe(true);
      });

      it("reports the spawn code or signal when there is no exit status", () => {
        const { thrown } = runFailing(
          join(targetDir, "killed"),
          Object.assign(new Error("x"), { signal: "SIGKILL" }),
        );
        expect((thrown as Error).message).toMatch(/signal SIGKILL/);

        const { thrown: t2 } = runFailing(
          join(targetDir, "eacces"),
          Object.assign(new Error("x"), { code: "EACCES" }),
        );
        expect((t2 as Error).message).toMatch(/EACCES/);
      });

      it("names a missing pnpm binary specifically", () => {
        const cause = Object.assign(new Error("spawnSync pnpm ENOENT"), {
          code: "ENOENT",
        });
        const { thrown } = runFailing(join(targetDir, "no-pnpm"), cause);

        expect((thrown as Error).message).toMatch(/pnpm was not found on PATH/);
        expect((thrown as Error).cause).toBe(cause);
      });
    });

    it("installs a requested pack alongside the baseline", () => {
      const packTarget = join(targetDir, "sub-pack");

      main([packTarget, "--skip-install", "--pack", "harness-extras"]);

      expect(
        existsSync(
          join(packTarget, ".claude", "hooks", "inject-decision-gate.mjs"),
        ),
      ).toBe(true);
      // harness-extras alone wires no verify step (the file-budget gate and
      // its check-file-budget.mjs script moved to the quality pack) -- the
      // baseline's own empty pack-steps file comes through untouched.
      expect(existsSync(join(packTarget, "bin", "check-file-budget.mjs"))).toBe(
        false,
      );
      const steps = JSON.parse(
        readFileSync(
          join(packTarget, "bin", "lib", "verify-steps.packs.json"),
          "utf8",
        ),
      ) as unknown[];
      expect(steps).toHaveLength(0);
    });

    it("installs the quality pack's agent and gate alongside harness-extras when both are requested", () => {
      const packTarget = join(targetDir, "sub-pack-quality");

      main([
        packTarget,
        "--skip-install",
        "--pack",
        "harness-extras",
        "--pack",
        "quality",
      ]);

      expect(
        existsSync(
          join(packTarget, ".claude", "hooks", "inject-decision-gate.mjs"),
        ),
      ).toBe(true);
      expect(
        existsSync(
          join(packTarget, ".claude", "agents", "type-design-analyzer.md"),
        ),
      ).toBe(true);
      expect(existsSync(join(packTarget, "bin", "check-file-budget.mjs"))).toBe(
        true,
      );
      const steps = JSON.parse(
        readFileSync(
          join(packTarget, "bin", "lib", "verify-steps.packs.json"),
          "utf8",
        ),
      ) as Array<{ id: string }>;
      expect(steps.map((step) => step.id)).toEqual(["file-budget"]);
    });

    it("installs the statusline pack as a live pack (no longer a retired name): its hooks and the subagent-rows plugin land and only statusLine is planted", () => {
      const packTarget = join(targetDir, "sub-pack-statusline");

      main([packTarget, "--skip-install", "--pack", "statusline"]);

      for (const file of ["statusline.mjs", "statusline-layout.mjs"]) {
        expect(existsSync(join(packTarget, ".claude", "hooks", file))).toBe(
          true,
        );
      }
      expect(
        existsSync(
          join(packTarget, ".claude", "hooks", "subagent-statusline.mjs"),
        ),
      ).toBe(false);
      expect(
        existsSync(
          join(
            packTarget,
            ".claude",
            "skills",
            "subagent-rows",
            ".claude-plugin",
            "plugin.json",
          ),
        ),
      ).toBe(true);
      const settings = JSON.parse(
        readFileSync(join(packTarget, ".claude", "settings.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(Object.hasOwn(settings, "statusLine")).toBe(true);
      expect(Object.hasOwn(settings, "subagentStatusLine")).toBe(false);
    });

    it("prints a caps summary when a pack is installed", () => {
      const packTarget = join(targetDir, "sub-pack-summary");
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);

      main([packTarget, "--skip-install", "--pack", "harness-extras"]);

      expect(
        logSpy.mock.calls.some(
          ([line]) =>
            typeof line === "string" && line.includes("templates/core:"),
        ),
      ).toBe(true);
      logSpy.mockRestore();
    });
  });

  describe("adopt mode", () => {
    it("auto-detects adopt for a directory containing package.json and writes .groundwork/ only", () => {
      const projectDir = join(targetDir, "existing-project");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );

      main([projectDir]);

      expect(
        existsSync(join(projectDir, ".groundwork", "inventory.json")),
      ).toBe(true);
      expect(
        existsSync(join(projectDir, ".groundwork", "adoption-report.md")),
      ).toBe(true);
      const inventory = JSON.parse(
        readFileSync(join(projectDir, ".groundwork", "inventory.json"), "utf8"),
      ) as Inventory;
      expect(inventory.modeSignal).toBe("found package.json");

      // Nothing outside .groundwork/ was written -- no git init, no install,
      // and the guarded (not the unguarded) skill installer was used.
      expect(gitInitMock).not.toHaveBeenCalled();
      expect(runInstallMock).not.toHaveBeenCalled();
      expect(installCustomizeSkillMock).not.toHaveBeenCalled();
      expect(installCustomizeSkillGuardedMock).toHaveBeenCalledWith(projectDir);
    });

    it("forces adopt mode via --adopt even on an empty directory", () => {
      const emptyTarget = join(targetDir, "forced-adopt");
      mkdirSync(emptyTarget);

      main([emptyTarget, "--adopt"]);

      expect(
        existsSync(join(emptyTarget, ".groundwork", "inventory.json")),
      ).toBe(true);
      expect(gitInitMock).not.toHaveBeenCalled();
    });

    it("rejects --force in adopt mode rather than writing anything", () => {
      const projectDir = join(targetDir, "existing-project2");
      mkdirSync(projectDir);
      writeFileSync(join(projectDir, "package.json"), "{}");

      expect(() => main([projectDir, "--force"])).toThrow(
        /no effect in adopt mode/,
      );
      expect(existsSync(join(projectDir, ".groundwork"))).toBe(false);
    });

    // Contract 1: --force in adopt mode is a usage error (exit 2), not a
    // plain runtime Error (exit 1) -- it is a contradictory flag/mode
    // combination knowable from argv alone, once mode is resolved, the same
    // class of mistake --adopt+--fresh already is.
    it("rejects --force in adopt mode with CliUsageError, not a plain Error", () => {
      const projectDir = join(targetDir, "existing-project2-usage");
      mkdirSync(projectDir);
      writeFileSync(join(projectDir, "package.json"), "{}");

      expect(() => main([projectDir, "--force"])).toThrow(CliUsageError);
      expect(() => main([projectDir, "--force"])).toThrow(
        /--force has no effect in adopt mode/,
      );
      expect(existsSync(join(projectDir, ".groundwork"))).toBe(false);
    });

    it("surveys every pack and stages it, unapplied, when no --pack is given", () => {
      const projectDir = join(targetDir, "existing-project3");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );

      main([projectDir]);

      const inventory = JSON.parse(
        readFileSync(join(projectDir, ".groundwork", "inventory.json"), "utf8"),
      ) as Inventory;
      expect(inventory.packs.some((p) => p.name === "harness-extras")).toBe(
        true,
      );

      // Staged, not installed: the payload lives under .groundwork/packs/,
      // each file under an inert .staged name, and the project's own
      // .claude/ tree was never created.
      expect(
        existsSync(
          join(
            projectDir,
            ".groundwork",
            "packs",
            "harness-extras",
            "files",
            ".claude",
            "hooks",
            "inject-decision-gate.mjs.staged",
          ),
        ),
      ).toBe(true);
      expect(
        existsSync(
          join(
            projectDir,
            ".groundwork",
            "packs",
            "harness-extras",
            "files",
            ".claude",
            "hooks",
            "inject-decision-gate.mjs",
          ),
        ),
      ).toBe(false);
      expect(
        existsSync(
          join(
            projectDir,
            ".groundwork",
            "packs",
            "harness-extras",
            "pack.json.staged",
          ),
        ),
      ).toBe(true);
      expect(existsSync(join(projectDir, ".claude"))).toBe(false);

      const stagedPack = inventory.stagedPacks.find(
        (p: StagedPack) => p.name === "harness-extras",
      );
      expect(stagedPack).toBeDefined();
      expect(stagedPack?.dir).toBe(".groundwork/packs/harness-extras");
      expect(stagedPack?.suffix).toBe(".staged");
      expect(stagedPack?.manifest.staged).toBe("pack.json.staged");
      const stagedHook = stagedPack?.files.find(
        (f: StagedPackFile) =>
          f.path === ".claude/hooks/inject-decision-gate.mjs",
      );
      expect(stagedHook?.staged).toBe(
        ".claude/hooks/inject-decision-gate.mjs.staged",
      );
    });

    it("records every pack's stagedPacks hashes matching an independent sha256 of both the staged copy on disk and the real templates/packs/<name>/ source file", () => {
      const projectDir = join(targetDir, "existing-project3-hashes");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );

      main([projectDir]);

      const inventory = JSON.parse(
        readFileSync(join(projectDir, ".groundwork", "inventory.json"), "utf8"),
      ) as Inventory;
      expect(inventory.stagedPacks.length).toBeGreaterThan(0);

      const here = dirname(fileURLToPath(import.meta.url));
      const packsSourceRoot = join(
        here,
        "..",
        "..",
        "..",
        "templates",
        "packs",
      );

      for (const pack of inventory.stagedPacks) {
        const packDir = join(projectDir, ".groundwork", "packs", pack.name);
        const manifestBytes = readFileSync(join(packDir, pack.manifest.staged));
        expect(pack.manifest.sha256).toBe(
          createHash("sha256").update(manifestBytes).digest("hex"),
        );
        for (const file of pack.files) {
          const stagedBytes = readFileSync(join(packDir, "files", file.staged));
          expect(file.sha256).toBe(
            createHash("sha256").update(stagedBytes).digest("hex"),
          );
          const sourceBytes = readFileSync(
            join(packsSourceRoot, pack.name, "files", file.path),
          );
          expect(file.sha256).toBe(
            createHash("sha256").update(sourceBytes).digest("hex"),
          );
        }
      }
    });

    // Round-3 item 4: inventory.packs (the survey) and
    // inventory.stagedPacks (the staged, inert copies) must describe
    // exactly the same packs, and for each pack the same set of files --
    // the survey's fileConflicts entries (one per file under the pack's
    // files/ tree, regardless of status) and the staged files/ tree (every
    // file, unconditionally -- unlike the baseline stager, which only
    // stages "absent" conflicts) must agree on the same relPath/path set.
    it("links inventory.packs to inventory.stagedPacks: the same set of pack names, and per pack the same set of file paths (fileConflicts vs staged files)", () => {
      const projectDir = join(targetDir, "existing-project-pack-link");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );

      main([projectDir]);

      const inventory = JSON.parse(
        readFileSync(join(projectDir, ".groundwork", "inventory.json"), "utf8"),
      ) as Inventory;

      const packNames = new Set(inventory.packs.map((p) => p.name));
      const stagedPackNames = new Set(
        inventory.stagedPacks.map((p: StagedPack) => p.name),
      );
      expect(packNames.size).toBeGreaterThan(0);
      expect(packNames).toEqual(stagedPackNames);

      for (const pack of inventory.packs) {
        const staged = inventory.stagedPacks.find(
          (p: StagedPack) => p.name === pack.name,
        );
        expect(staged).toBeDefined();
        const conflictPaths = new Set(pack.fileConflicts.map((c) => c.relPath));
        const stagedPaths = new Set(
          (staged?.files ?? []).map((f: StagedPackFile) => f.path),
        );
        expect(conflictPaths.size).toBeGreaterThan(0);
        expect(conflictPaths).toEqual(stagedPaths);
      }
    });

    // Contract 1: --pack in adopt mode is rejected up front as a usage
    // error, rather than silently ignored while the survey proceeds to
    // stage every pack regardless (the OLD contract, dropped by this fix --
    // see the previous test for its replacement covering the no--pack
    // case).
    it("rejects --pack in adopt mode as a usage error, rather than silently ignoring it", () => {
      const projectDir = join(targetDir, "existing-project3-pack-usage");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );

      expect(() => main([projectDir, "--pack", "harness-extras"])).toThrow(
        CliUsageError,
      );
      expect(() => main([projectDir, "--pack", "harness-extras"])).toThrow(
        /no effect in adopt mode/,
      );
      expect(existsSync(join(projectDir, ".groundwork"))).toBe(false);
    });

    it("stages absent baseline files at .groundwork/baseline/ as <path>.staged, each with a sha256 matching the staged bytes, without touching the project", () => {
      const projectDir = join(targetDir, "existing-project4");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );

      main([projectDir]);

      const inventory = JSON.parse(
        readFileSync(join(projectDir, ".groundwork", "inventory.json"), "utf8"),
      ) as Inventory;

      expect(inventory.stagedBaseline.dir).toBe(".groundwork/baseline");
      expect(inventory.stagedBaseline.suffix).toBe(".staged");
      expect(inventory.stagedBaseline.files.length).toBeGreaterThan(0);
      const paths = inventory.stagedBaseline.files.map((f) => f.path);
      for (const file of inventory.stagedBaseline.files) {
        expect(file.staged).toBe(`${file.path}.staged`);
        const stagedPath = join(
          projectDir,
          ".groundwork",
          "baseline",
          file.staged,
        );
        expect(existsSync(stagedPath)).toBe(true);
        expect(file.sha256).toBe(
          createHash("sha256").update(readFileSync(stagedPath)).digest("hex"),
        );
      }
      // package.json already exists in the project (a key-level conflict,
      // never "absent") -- it must not be staged, while a real baseline
      // file this fixture never created (eslint.config.js) must be.
      expect(paths).toContain("eslint.config.js");
      expect(paths).not.toContain("package.json");
    });

    it("throws EEXIST instead of following a symlink raced into place at adoption-report.md mid-run, leaving the outside file byte-identical (the 'wx' flag's guarantee)", () => {
      const projectDir = join(targetDir, "existing-project-report-symlink");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );

      const outsideDir = mkdtempSync(
        join(tmpdir(), "main-run-report-symlink-outside-"),
      );
      const outsidePath = join(outsideDir, "sensitive.txt");
      writeFileSync(outsidePath, "do not touch\n");
      const reportPath = join(projectDir, ".groundwork", "adoption-report.md");

      // Simulates the race the "wx" flag guards against: nothing is stale
      // at this path when runAdopt starts (it already deleted any stale
      // report up front), but something plants a symlink here DURING the
      // run, before the report write itself. installCustomizeSkillGuarded
      // is the last call before that write (see main.ts), so it's the one
      // reachable seam a test can use to land a symlink exactly in that
      // window without reaching into main()'s own internals.
      installCustomizeSkillGuardedMock.mockImplementationOnce(() => {
        mkdirSync(join(projectDir, ".groundwork"), { recursive: true });
        symlinkSync(outsidePath, reportPath);
        return { filesWritten: [], location: "claude" as const };
      });

      try {
        expect(() => main([projectDir])).toThrow(/EEXIST/);

        // The write never happened: "wx" refuses to open a path that
        // already exists (symlink or not) rather than following it, so the
        // outside file is never touched.
        expect(readFileSync(outsidePath, "utf8")).toBe("do not touch\n");
        expect(lstatSync(reportPath).isSymbolicLink()).toBe(true);
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }
    });

    it("deletes a stale .groundwork/adoption-decisions.json before staging, the same as inventory.json/adoption-report.md", () => {
      const projectDir = join(targetDir, "existing-project-decisions-stale");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );
      mkdirSync(join(projectDir, ".groundwork"), { recursive: true });
      const decisionsPath = join(
        projectDir,
        ".groundwork",
        "adoption-decisions.json",
      );
      writeFileSync(decisionsPath, JSON.stringify({ stale: true }));

      main([projectDir]);

      // A stale decisions file reflects decisions made against a now-replaced
      // inventory/report; runAdopt must clear it the same way it clears
      // inventory.json/adoption-report.md before staging.
      expect(existsSync(decisionsPath)).toBe(false);
    });

    it("deletes a stale .groundwork/customization-report.md before staging, the same as the other previous-run files", () => {
      const projectDir = join(
        targetDir,
        "existing-project-customization-stale",
      );
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );
      mkdirSync(join(projectDir, ".groundwork"), { recursive: true });
      const customizationPath = join(
        projectDir,
        ".groundwork",
        "customization-report.md",
      );
      writeFileSync(customizationPath, "stale customization report\n");

      main([projectDir]);

      // /customize's report describes a replaced inventory; a re-run must
      // clear it so it is never mistaken for the new run's.
      expect(existsSync(customizationPath)).toBe(false);
    });

    // Round-3 item 1: a symlinked .groundwork/baseline is now refused BEFORE
    // the three stale .groundwork/ files are deleted (see
    // main-symlink-refusal-order.test.ts for the full contract) -- so,
    // unlike before that fix, the stale inventory.json/adoption-report.md
    // here survive the failed run untouched rather than being deleted up
    // front.
    it("refuses a symlinked .groundwork/baseline before deleting the stale report/inventory.json, leaving them untouched", () => {
      const projectDir = join(targetDir, "existing-project-ordering");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );
      mkdirSync(join(projectDir, ".groundwork"), { recursive: true });
      writeFileSync(
        join(projectDir, ".groundwork", "inventory.json"),
        "stale inventory\n",
      );
      writeFileSync(
        join(projectDir, ".groundwork", "adoption-report.md"),
        "stale report\n",
      );

      const outsideDir = mkdtempSync(
        join(tmpdir(), "main-run-ordering-outside-"),
      );
      writeFileSync(join(outsideDir, "sentinel.txt"), "do not touch");
      symlinkSync(
        outsideDir,
        join(projectDir, ".groundwork", "baseline"),
        "dir",
      );

      try {
        expect(() => main([projectDir])).toThrow(/symlink/);

        expect(
          existsSync(join(projectDir, ".groundwork", "inventory.json")),
        ).toBe(true);
        expect(
          readFileSync(
            join(projectDir, ".groundwork", "inventory.json"),
            "utf8",
          ),
        ).toBe("stale inventory\n");
        expect(
          existsSync(join(projectDir, ".groundwork", "adoption-report.md")),
        ).toBe(true);
        expect(
          readFileSync(
            join(projectDir, ".groundwork", "adoption-report.md"),
            "utf8",
          ),
        ).toBe("stale report\n");
        expect(readFileSync(join(outsideDir, "sentinel.txt"), "utf8")).toBe(
          "do not touch",
        );
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }
    });

    it("writes adoption-report.md, then inventory.json last, on a normal run", () => {
      const projectDir = join(targetDir, "existing-project-order-normal");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );
      writeOrderMock.mockClear();

      main([projectDir]);

      // renderReport's result is written to adoption-report.md immediately
      // after it's called; writeInventory writes inventory.json itself --
      // the call order below is a direct proxy for the file-write order the
      // contract requires (report, then inventory.json last).
      expect(
        writeOrderMock.mock.calls.map((call: unknown[]) => call[0]),
      ).toEqual(["report", "inventory"]);
      expect(
        existsSync(join(projectDir, ".groundwork", "inventory.json")),
      ).toBe(true);
    });

    // Round-3 item 3: installCustomizeSkillGuarded throwing is one of the
    // failures past the point of no return (the three stale .groundwork/
    // files are already deleted by the time it runs) that now gets wrapped
    // -- see main-adopt-failure-wrapping.test.ts for the full contract
    // across every such failure. Neither inventory.json nor
    // adoption-report.md exists when it throws either way; what changed is
    // that the raw cause's message is chained via `cause`, not the thrown
    // error's own `message`.
    it("runs installCustomizeSkillGuarded BEFORE writing inventory.json/adoption-report.md -- neither file exists when it throws, and the failure is wrapped with the original chained as cause", () => {
      const projectDir = join(targetDir, "existing-project-skill-order");
      mkdirSync(projectDir);
      writeFileSync(
        projectDir + "/package.json",
        JSON.stringify({ name: "acme", type: "module" }),
      );
      // Seed all three stale .groundwork/ files from a PREVIOUS run, so the
      // wrapped failure's "adoption-decisions.json ... removed" wording is
      // legitimately true here (item 6: removedStaleFilesError names only
      // the files that existed before the run -- a bare first run, with
      // nothing to seed, must NOT claim this, see
      // main-adopt-removed-files-wording.test.ts).
      const groundworkDir = join(projectDir, ".groundwork");
      mkdirSync(groundworkDir, { recursive: true });
      writeFileSync(join(groundworkDir, "inventory.json"), "stale inventory\n");
      writeFileSync(
        join(groundworkDir, "adoption-report.md"),
        "stale report\n",
      );
      writeFileSync(
        join(groundworkDir, "adoption-decisions.json"),
        "stale decisions\n",
      );
      const cause = new Error("simulated guarded skill install failure");
      installCustomizeSkillGuardedMock.mockImplementationOnce(() => {
        throw cause;
      });

      let thrown: unknown;
      try {
        main([projectDir]);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toMatch(/adoption-decisions\.json/);
      expect((thrown as Error).message).toMatch(/removed/);
      expect((thrown as Error).message).toMatch(/re-run/);
      expect((thrown as Error).cause).toBe(cause);

      expect(
        existsSync(join(projectDir, ".groundwork", "inventory.json")),
      ).toBe(false);
      expect(
        existsSync(join(projectDir, ".groundwork", "adoption-report.md")),
      ).toBe(false);
    });

    // Contract 2: --adopt against a target directory that does not exist
    // yet is a clean usage error, not an uncaught filesystem exception --
    // resolveMode checks existence before forcing adopt, so a missing
    // target never reaches surveyProject's readdirSync call.
    it("rejects --adopt against a nonexistent target directory as a usage error, not a raw filesystem exception", () => {
      const missing = join(targetDir, "does-not-exist-yet");

      expect(() => main([missing, "--adopt"])).toThrow(CliUsageError);
      expect(() => main([missing, "--adopt"])).toThrow(
        /does not exist -- --adopt needs an existing project to survey/,
      );
      expect(existsSync(missing)).toBe(false);
    });
  });

  describe("--help / --version", () => {
    it("prints usage and returns for --help without requiring a target directory", () => {
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);
      main(["--help"]);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringMatching(/usage: m3l-groundwork/),
      );
      logSpy.mockRestore();
    });

    it("prints a version string and returns for --version", () => {
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);
      main(["--version"]);
      // Not a plain X.Y.Z: this project is in Changesets prerelease mode
      // (.changeset/pre.json), so the real version is X.Y.Z-next.N most of
      // the time -- see resolveCliVersion's own test in inventory.test.ts.
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringMatching(/^\d+\.\d+\.\d+(-[0-9A-Za-z-.]+)?$/),
      );
      logSpy.mockRestore();
    });
  });

  describe("--list-packs", () => {
    function bareLines(columns?: number): string[] {
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);
      const had = Object.getOwnPropertyDescriptor(process.stdout, "columns");
      if (columns !== undefined) {
        Object.defineProperty(process.stdout, "columns", {
          value: columns,
          configurable: true,
          writable: true,
        });
      }
      try {
        main(["--list-packs"]);
        return logSpy.mock.calls.flatMap(([line]) => String(line).split("\n"));
      } finally {
        logSpy.mockRestore();
        if (columns !== undefined) {
          if (had === undefined) {
            Reflect.deleteProperty(process.stdout, "columns");
          } else {
            Object.defineProperty(process.stdout, "columns", had);
          }
        }
      }
    }

    /** The table block: everything before the first empty line. */
    function tableBlock(lines: string[]): string[] {
      const end = lines.indexOf("");
      return end === -1 ? lines : lines.slice(0, end);
    }

    /** A row's text for the column starting at `from` (to `to`), continuation lines included. */
    function cellOf(
      block: string[],
      name: string,
      from: number,
      to?: number,
    ): string {
      const index = block.findIndex((l) => l.startsWith(`${name} `));
      expect(index, `a row for ${name}`).toBeGreaterThan(0);
      const parts = [(block[index] ?? "").slice(from, to).trim()];
      for (const line of block.slice(index + 1)) {
        if (!line.startsWith(" ".repeat(from))) break;
        parts.push(line.slice(from, to).trim());
      }
      return parts.filter((part) => part !== "").join(" ");
    }

    it("prints every available pack without requiring a target directory", () => {
      const lines = bareLines();
      for (const name of listPackNames()) {
        expect(lines.some((l) => l.startsWith(`${name} `))).toBe(true);
      }
    });

    it("starts with a PACK / MODES / SUMMARY header and prints no project or status", () => {
      const lines = bareLines();
      expect(lines[0]).toMatch(/^PACK +MODES +SUMMARY$/);
      expect(lines.some((l) => /^project:/i.test(l))).toBe(false);
      expect(lines.some((l) => l.includes("[installed]"))).toBe(false);
    });

    it("prints one row per pack in listPackNames() order, with its modes and its summary", () => {
      const lines = bareLines();
      const block = tableBlock(lines);
      const header = block[0] ?? "";
      const modesAt = header.indexOf("MODES");
      const summaryAt = header.indexOf("SUMMARY");
      const names = listPackNames();
      const rowIndexes = names.map((name) =>
        block.findIndex((l) => l.startsWith(`${name} `)),
      );
      expect(rowIndexes.every((i) => i > 0)).toBe(true);
      expect(rowIndexes).toEqual([...rowIndexes].sort((x, y) => x - y));
      for (const name of names) {
        const { manifest } = loadPack(name);
        expect(cellOf(block, name, modesAt, summaryAt)).toBe(
          manifest.modes.join(", "),
        );
        expect(cellOf(block, name, summaryAt)).toBe(manifest.summary);
      }
      expect(
        block.filter((l) => /^\S/.test(l)).length,
        "header plus one row per pack",
      ).toBe(names.length + 1);
    });

    it("prints a blank line after the table, then exactly the two install and status lines", () => {
      const lines = bareLines();
      expect(lines.slice(-3)).toEqual([
        "",
        "Install:  --pack <name> when creating a project, --add-pack <name> in an existing one",
        "Status of a project's packs:  npx @monte3l/groundwork --list-packs <dir>",
      ]);
      expect(lines.indexOf("")).toBe(lines.length - 3);
    });

    it("no longer prints the (modes: ...) form or any pack's long description", () => {
      const output = bareLines().join("\n");
      expect(output).not.toContain("(modes:");
      for (const name of listPackNames()) {
        expect(output).not.toContain(loadPack(name).manifest.description);
      }
    });

    it.each([60, 120])(
      "wraps the table so no table line exceeds %i columns",
      (columns) => {
        const block = tableBlock(bareLines(columns));
        expect(block.length).toBeGreaterThan(listPackNames().length);
        for (const line of block) {
          expect(line.length).toBeLessThanOrEqual(columns);
        }
        // A pack's whole summary survives the wrap.
        const summaryAt = (block[0] ?? "").indexOf("SUMMARY");
        for (const name of listPackNames()) {
          expect(cellOf(block, name, summaryAt)).toBe(
            loadPack(name).manifest.summary,
          );
        }
      },
    );

    it("wraps a narrow terminal onto more lines than a wide one", () => {
      expect(tableBlock(bareLines(60)).length).toBeGreaterThan(
        tableBlock(bareLines(120)).length,
      );
    });
  });

  describe("--list-packs <dir>", () => {
    const TOKENS = { PROJECT_NAME: "acme", YEAR: "2026" };

    function bootstrapProject(packs: string[]): string {
      const dir = join(targetDir, "proj");
      emitTemplate(templatesCoreDir(), dir, TOKENS);
      for (const name of packs) {
        installPack(loadPack(name), dir, TOKENS);
      }
      return dir;
    }

    function listLines(argv: string[]): string[] {
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation(() => undefined);
      try {
        main(argv);
        return logSpy.mock.calls.flatMap(([line]) => String(line).split("\n"));
      } finally {
        logSpy.mockRestore();
      }
    }

    const STATUS_ORDER = [
      "installed",
      "outdated",
      "damaged",
      "partial",
      "undetermined",
      "not installed",
    ];

    interface Row {
      name: string;
      status: string;
      summary: string;
      details: string[];
    }

    /** Parses the PACK / STATUS / SUMMARY table (rows, wrapped summaries and detail lines) out of the output. */
    function parseTable(lines: string[]): Row[] {
      const headerAt = lines.findIndex((l) =>
        /^PACK +STATUS +SUMMARY$/.test(l),
      );
      expect(
        headerAt,
        "a PACK / STATUS / SUMMARY header",
      ).toBeGreaterThanOrEqual(0);
      const header = lines[headerAt] ?? "";
      const statusAt = header.indexOf("STATUS");
      const summaryAt = header.indexOf("SUMMARY");
      const rows: Row[] = [];
      for (let i = headerAt + 1; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (line === "") break;
        if (/^ {3}/.test(line)) {
          const last = rows.at(-1);
          if (last !== undefined) last.summary += ` ${line.trim()}`;
        } else if (/^ {2}\S/.test(line)) {
          rows.at(-1)?.details.push(line);
        } else {
          rows.push({
            name: line.slice(0, statusAt).trim(),
            status: line.slice(statusAt, summaryAt).trim(),
            summary: line.slice(summaryAt).trim(),
            details: [],
          });
        }
      }
      return rows;
    }

    function expectedSummary(name: string): string {
      const { manifest } = loadPack(name);
      return manifest.modes.includes("adopt")
        ? manifest.summary
        : `${manifest.summary} (fresh mode only)`;
    }

    function rowOf(rows: Row[], name: string): Row {
      const row = rows.find((r) => r.name === name);
      expect(row, `a row for ${name}`).toBeDefined();
      return row as Row;
    }

    function expectSortedByStatusThenName(rows: Row[]): void {
      const keys = rows.map((r) => [STATUS_ORDER.indexOf(r.status), r.name]);
      for (const [rank] of keys) expect(rank).toBeGreaterThanOrEqual(0);
      expect(keys).toEqual(
        [...keys].sort(
          (x, y) =>
            (x[0] as number) - (y[0] as number) ||
            String(x[1]).localeCompare(String(y[1]), "en"),
        ),
      );
    }

    function writeLedger(dir: string, packs: Record<string, unknown>[]): void {
      mkdirSync(join(dir, ".groundwork"), { recursive: true });
      writeFileSync(
        join(dir, ".groundwork", "installed-packs.json"),
        JSON.stringify({ schemaVersion: 1, packs }),
      );
    }

    const STALE = { cliVersion: "0.0.1", manifestSha256: "0".repeat(64) };

    /** Every entry (path, kind, size, content hash) under a tree. */
    function snapshot(dir: string): string[] {
      const out: string[] = [];
      const walk = (current: string): void => {
        for (const name of readdirSync(current).sort()) {
          const full = join(current, name);
          const stat = lstatSync(full);
          if (stat.isDirectory()) {
            out.push(`d ${full}`);
            walk(full);
          } else if (stat.isSymbolicLink()) {
            out.push(`l ${full}`);
          } else {
            const hash = createHash("sha256")
              .update(readFileSync(full))
              .digest("hex");
            out.push(`f ${full} ${String(stat.mtimeMs)} ${hash}`);
          }
        }
      };
      walk(dir);
      return out;
    }

    describe("the Project: line", () => {
      it("says bootstrapped by groundwork and prints no evidence for a bootstrapped project", () => {
        const dir = bootstrapProject(["licensing"]);
        const lines = listLines(["--list-packs", dir]);
        expect(lines[0]).toBe("Project: bootstrapped by groundwork");
        expect(lines[1]).toBe("");
        expect(lines[2]).toMatch(/^PACK +STATUS +SUMMARY$/);
      });

      it("says adopted by groundwork and prints no evidence for an adopted project", () => {
        const dir = join(targetDir, "adopted");
        mkdirSync(join(dir, ".groundwork"), { recursive: true });
        writeFileSync(
          join(dir, ".groundwork", "inventory.json"),
          JSON.stringify({ schemaVersion: 1 }),
        );
        const lines = listLines(["--list-packs", dir]);
        expect(lines[0]).toBe("Project: adopted by groundwork");
        expect(lines[1]).toBe("");
        expect(lines[2]).toMatch(/^PACK +STATUS +SUMMARY$/);
      });

      it("says an adopt run that did not finish, then the evidence on indented lines", () => {
        const dir = join(targetDir, "half-adopted");
        mkdirSync(join(dir, ".groundwork"), { recursive: true });
        writeFileSync(join(dir, ".groundwork", "adoption-report.md"), "x");
        const lines = listLines(["--list-packs", dir]);
        expect(lines[0]).toBe("Project: an adopt run that did not finish");
        expect(lines[1]).toMatch(/^ {2}\S/);
        const blank = lines.indexOf("");
        expect(lines.slice(1, blank).join("\n")).toContain(
          "adoption-report.md",
        );
        expect(blank).toBeGreaterThanOrEqual(2);
        for (const evidence of lines.slice(1, blank)) {
          expect(evidence).toMatch(/^ {2}\S/);
        }
        expect(lines[blank + 1]).toMatch(/^PACK +STATUS +SUMMARY$/);
      });

      it("says not set up by groundwork, then the evidence on indented lines, for an unrecognized directory", () => {
        const lines = listLines(["--list-packs", targetDir]);
        expect(lines[0]).toBe("Project: not set up by groundwork");
        expect(lines[1]).toMatch(/^ {2}\S/);
        const blank = lines.indexOf("");
        expect(blank).toBeGreaterThanOrEqual(2);
        for (const evidence of lines.slice(1, blank)) {
          expect(evidence).toMatch(/^ {2}\S/);
        }
        expect(lines[blank + 1]).toMatch(/^PACK +STATUS +SUMMARY$/);
      });

      it("never prints schemaVersion, ledger or the old project: form", () => {
        const adopted = join(targetDir, "adopted-2");
        mkdirSync(join(adopted, ".groundwork"), { recursive: true });
        writeFileSync(
          join(adopted, ".groundwork", "inventory.json"),
          JSON.stringify({ schemaVersion: 6 }),
        );
        const bootstrapped = bootstrapProject(["statusline"]);
        writeLedger(bootstrapped, [{ name: "statusline", ...STALE }]);
        for (const dir of [adopted, bootstrapped, targetDir]) {
          const output = listLines(["--list-packs", dir]).join("\n");
          expect(output).not.toContain("schemaVersion");
          expect(output).not.toContain("ledger");
          expect(output).not.toMatch(/^project:/m);
        }
      });
    });

    describe("the pack table", () => {
      it("lists every pack exactly once with its status and summary", () => {
        const dir = bootstrapProject(["licensing"]);
        const rows = parseTable(listLines(["--list-packs", dir]));
        expect(rows.map((r) => r.name).sort()).toEqual(listPackNames());
        for (const name of listPackNames()) {
          expect(rowOf(rows, name).summary).toBe(expectedSummary(name));
        }
        expect(rowOf(rows, "licensing").status).toBe("installed");
        expect(rowOf(rows, "statusline").status).toBe("not installed");
      });

      it("appends (fresh mode only) to the summary of exactly the packs whose modes lack adopt", () => {
        const dir = bootstrapProject([]);
        const rows = parseTable(listLines(["--list-packs", dir]));
        const freshOnly = listPackNames().filter(
          (name) => !loadPack(name).manifest.modes.includes("adopt"),
        );
        expect(freshOnly.length).toBeGreaterThan(0);
        for (const name of listPackNames()) {
          expect(rowOf(rows, name).summary.endsWith(" (fresh mode only)")).toBe(
            freshOnly.includes(name),
          );
        }
      });

      it("no longer prints the (modes: ...) form, a bracketed status or any pack's long description", () => {
        const dir = bootstrapProject(["licensing"]);
        const output = listLines(["--list-packs", dir]).join("\n");
        expect(output).not.toContain("(modes:");
        expect(output).not.toMatch(
          /\[(installed|partial|outdated|not installed|undetermined)\]/,
        );
        for (const name of listPackNames()) {
          expect(output).not.toContain(loadPack(name).manifest.description);
        }
      });

      it("sorts rows installed, outdated, partial, then not installed, each group by name", () => {
        const dir = bootstrapProject(["licensing", "github", "statusline"]);
        rmSync(
          join(dir, ".claude", "skills", "watching-pr-checks", "SKILL.md"),
        );
        writeLedger(dir, [{ name: "statusline", ...STALE }]);
        const rows = parseTable(listLines(["--list-packs", dir]));
        expect(rowOf(rows, "licensing").status).toBe("installed");
        expect(rowOf(rows, "statusline").status).toBe("outdated");
        expect(rowOf(rows, "github").status).toBe("partial");
        expect(rows.slice(0, 3).map((r) => r.name)).toEqual([
          "licensing",
          "statusline",
          "github",
        ]);
        expectSortedByStatusThenName(rows);
        const notInstalled = rows.filter((r) => r.status === "not installed");
        expect(notInstalled.length).toBeGreaterThan(0);
      });

      it("puts partial rows between outdated and not installed", () => {
        const dir = bootstrapProject(["licensing", "statusline"]);
        rmSync(join(dir, "bin", "check-license-headers.mjs"));
        writeLedger(dir, [{ name: "statusline", ...STALE }]);
        const rows = parseTable(listLines(["--list-packs", dir]));
        expect(rows[0]?.name).toBe("statusline");
        expect(rows[0]?.status).toBe("outdated");
        expect(rows[1]?.name).toBe("licensing");
        expect(rows[1]?.status).toBe("partial");
        expect(rows.slice(2).every((r) => r.status === "not installed")).toBe(
          true,
        );
        expectSortedByStatusThenName(rows);
      });

      it("puts undetermined rows before not installed ones, still sorted", () => {
        const dir = bootstrapProject([]);
        writeFileSync(join(dir, ".claude", "settings.json"), "{ broken");
        const rows = parseTable(listLines(["--list-packs", dir]));
        expect(rowOf(rows, "statusline").status).toBe("undetermined");
        expect(rows.some((r) => r.status === "not installed")).toBe(false);
        expectSortedByStatusThenName(rows);
      });

      it("accepts the directory before --list-packs too", () => {
        const dir = bootstrapProject(["licensing"]);
        const rows = parseTable(listLines([dir, "--list-packs"]));
        expect(rowOf(rows, "licensing").status).toBe("installed");
      });

      it("marks a ledger-listed pack installed", () => {
        const dir = bootstrapProject(["statusline"]);
        writeLedger(dir, [{ name: "statusline" }]);
        const rows = parseTable(listLines(["--list-packs", dir]));
        expect(rowOf(rows, "statusline").status).toBe("installed");
        expect(rowOf(rows, "statusline").details).toEqual([]);
      });

      it.each([60, 120])("wraps header and rows to %i columns", (columns) => {
        const dir = bootstrapProject(["licensing"]);
        const had = Object.getOwnPropertyDescriptor(process.stdout, "columns");
        Object.defineProperty(process.stdout, "columns", {
          value: columns,
          configurable: true,
          writable: true,
        });
        let lines: string[];
        try {
          lines = listLines(["--list-packs", dir]);
        } finally {
          if (had === undefined) {
            Reflect.deleteProperty(process.stdout, "columns");
          } else {
            Object.defineProperty(process.stdout, "columns", had);
          }
        }
        const rows = parseTable(lines);
        const headerAt = lines.findIndex((l) => /^PACK +STATUS/.test(l));
        const tableLines = lines
          .slice(headerAt)
          .filter((l) => l !== "" && !/^ {2}\S/.test(l))
          .filter((l) => !l.startsWith("Add one:") && !l.startsWith("note:"));
        expect(tableLines.length).toBeGreaterThan(listPackNames().length);
        for (const line of tableLines) {
          expect(line.length).toBeLessThanOrEqual(columns);
        }
        expect(rowOf(rows, "licensing").summary).toBe(
          expectedSummary("licensing"),
        );
      });
    });

    describe("detail lines", () => {
      it("prints no detail lines for installed, not installed or undetermined packs", () => {
        const dir = bootstrapProject(["licensing"]);
        const rows = parseTable(listLines(["--list-packs", dir]));
        for (const row of rows) expect(row.details).toEqual([]);
        // bootstrapProject reuses one directory, so start from a fresh one: no pack is installed
        const broken = join(targetDir, "broken");
        emitTemplate(templatesCoreDir(), broken, TOKENS);
        writeFileSync(join(broken, ".claude", "settings.json"), "{ broken");
        for (const row of parseTable(listLines(["--list-packs", broken]))) {
          expect(row.details).toEqual([]);
        }
      });

      it("names the missing file under a partial pack", () => {
        const dir = bootstrapProject(["licensing"]);
        rmSync(join(dir, "bin", "check-license-headers.mjs"));
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "licensing",
        );
        expect(row.status).toBe("partial");
        expect(row.details).toEqual([
          "  missing: bin/check-license-headers.mjs",
        ]);
      });

      it("names a changed file, after the missing line", () => {
        const dir = bootstrapProject(["licensing"]);
        rmSync(join(dir, "bin", "check-license-headers.mjs"));
        writeFileSync(join(dir, "REUSE.toml"), "# edited\n");
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "licensing",
        );
        expect(row.status).toBe("partial");
        expect(row.details).toEqual([
          "  missing: bin/check-license-headers.mjs",
          "  changed: REUSE.toml",
        ]);
      });

      it("lists at most five paths, then (+N more)", () => {
        const dir = bootstrapProject(["statusline"]);
        const removed = [
          ".claude/hooks/statusline-layout.mjs",
          ".claude/hooks/statusline.mjs",
          ".claude/skills/subagent-rows/hooks/row-format.mjs",
          ".claude/skills/subagent-rows/hooks/hooks.json",
          ".claude/skills/subagent-rows/hooks/register.mjs",
          ".claude/skills/subagent-rows/.claude-plugin/plugin.json",
        ];
        for (const rel of removed.slice(0, 5)) rmSync(join(dir, rel));
        let row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "statusline",
        );
        expect(row.status).toBe("partial");
        expect(row.details).toHaveLength(1);
        const exactlyFive = /^ {2}missing: (.+)$/.exec(row.details[0] ?? "");
        expect(exactlyFive?.[1]?.split(", ")).toHaveLength(5);
        expect(row.details[0]).not.toContain("more)");

        rmSync(join(dir, removed[5] as string));
        row = rowOf(parseTable(listLines(["--list-packs", dir])), "statusline");
        const capped = /^ {2}missing: (.+) \(\+1 more\)$/.exec(
          row.details[0] ?? "",
        );
        expect(capped).not.toBeNull();
        expect(capped?.[1]?.split(", ")).toHaveLength(5);
        for (const path of capped?.[1]?.split(", ") ?? []) {
          expect(removed).toContain(path);
        }
      });

      it("explains a partial pack whose files are all there but whose wiring is not merged", () => {
        const dir = bootstrapProject(["licensing"]);
        writeFileSync(
          join(dir, "bin", "lib", "verify-steps.packs.json"),
          "[]\n",
        );
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "licensing",
        );
        expect(row.status).toBe("partial");
        expect(row.details).toEqual([
          "  wiring: not fully merged into the project's settings",
        ]);
      });

      it("explains an outdated pack with the CLI version that installed it", () => {
        const dir = bootstrapProject(["statusline"]);
        writeLedger(dir, [{ name: "statusline", ...STALE }]);
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "statusline",
        );
        expect(row.status).toBe("outdated");
        expect(row.details).toEqual([
          "  installed by CLI 0.0.1; this CLI ships a different copy (see --check-update)",
        ]);
      });

      it("lists missing files before the installed-by line for an outdated pack", () => {
        const dir = bootstrapProject(["statusline"]);
        writeLedger(dir, [{ name: "statusline", ...STALE }]);
        rmSync(join(dir, ".claude", "hooks", "statusline.mjs"));
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "statusline",
        );
        expect(row.status).toBe("outdated");
        expect(row.details).toEqual([
          "  missing: .claude/hooks/statusline.mjs",
          "  installed by CLI 0.0.1; this CLI ships a different copy (see --check-update)",
        ]);
      });

      it("keeps each detail line directly under its own pack's row", () => {
        const dir = bootstrapProject(["licensing", "statusline"]);
        rmSync(join(dir, "bin", "check-license-headers.mjs"));
        writeLedger(dir, [{ name: "statusline", ...STALE }]);
        const lines = listLines(["--list-packs", dir]);
        const rows = parseTable(lines);
        expect(rowOf(rows, "licensing").details.join("\n")).toContain(
          "missing:",
        );
        expect(rowOf(rows, "statusline").details.join("\n")).toContain(
          "installed by CLI 0.0.1",
        );
        const licensingAt = lines.findIndex((l) => l.startsWith("licensing "));
        const afterRow = lines
          .slice(licensingAt + 1)
          .find((l) => !/^ {3}/.test(l));
        expect(afterRow).toMatch(/^ {2}missing: /);
      });
    });

    describe("damaged packs", () => {
      const LICENSING_FILE = "bin/check-license-headers.mjs";

      /** A project whose ledger lists `names`, with `licensing`'s script deleted. */
      function damagedProject(names: string[] = ["licensing"]): string {
        const dir = bootstrapProject(["licensing", "statusline"]);
        writeLedger(
          dir,
          names.map((name) => ({ name, cliVersion: resolveCliVersion() })),
        );
        rmSync(join(dir, LICENSING_FILE));
        return dir;
      }

      it("labels a ledger pack with a deleted file damaged and lists the file under it", () => {
        const dir = damagedProject();
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "licensing",
        );
        expect(row.status).toBe("damaged");
        expect(row.details).toEqual([`  missing: ${LICENSING_FILE}`]);
      });

      it("lists a changed file after the missing line, like a partial pack", () => {
        const dir = damagedProject();
        writeFileSync(join(dir, "REUSE.toml"), "# edited\n");
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "licensing",
        );
        expect(row.status).toBe("damaged");
        expect(row.details).toEqual([
          `  missing: ${LICENSING_FILE}`,
          "  changed: REUSE.toml",
        ]);
      });

      it("keeps a ledger pack with only a changed file installed, with no detail lines", () => {
        const dir = bootstrapProject(["licensing"]);
        writeLedger(dir, [{ name: "licensing" }]);
        writeFileSync(join(dir, "REUSE.toml"), "# edited\n");
        const lines = listLines(["--list-packs", dir]);
        const row = rowOf(parseTable(lines), "licensing");
        expect(row.status).toBe("installed");
        expect(row.details).toEqual([]);
        expect(lines.some((l) => l.startsWith("Repair:"))).toBe(false);
      });

      it("lists at most five missing paths, then (+N more)", () => {
        const dir = bootstrapProject(["statusline"]);
        writeLedger(dir, [
          { name: "statusline", cliVersion: resolveCliVersion() },
        ]);
        const removed = [
          ".claude/hooks/statusline-layout.mjs",
          ".claude/hooks/statusline.mjs",
          ".claude/skills/subagent-rows/hooks/row-format.mjs",
          ".claude/skills/subagent-rows/hooks/hooks.json",
          ".claude/skills/subagent-rows/hooks/register.mjs",
          ".claude/skills/subagent-rows/.claude-plugin/plugin.json",
        ];
        for (const rel of removed) rmSync(join(dir, rel));
        const row = rowOf(
          parseTable(listLines(["--list-packs", dir])),
          "statusline",
        );
        expect(row.status).toBe("damaged");
        const capped = /^ {2}missing: (.+) \(\+1 more\)$/.exec(
          row.details[0] ?? "",
        );
        expect(capped).not.toBeNull();
        expect(capped?.[1]?.split(", ")).toHaveLength(5);
      });

      it("sorts damaged after outdated and before partial (then not installed)", () => {
        // damaged: licensing; outdated: statusline; partial: publishing (no ledger, file deleted)
        const dir = bootstrapProject(["licensing", "statusline", "publishing"]);
        writeLedger(dir, [
          { name: "licensing", cliVersion: resolveCliVersion() },
          { name: "statusline", ...STALE },
        ]);
        rmSync(join(dir, LICENSING_FILE));
        rmSync(join(dir, "bin", "check-publish-version.mjs"));
        const rows = parseTable(listLines(["--list-packs", dir]));
        expect(rowOf(rows, "licensing").status).toBe("damaged");
        expect(rowOf(rows, "statusline").status).toBe("outdated");
        expect(rowOf(rows, "publishing").status).toBe("partial");
        const order = rows.map((r) => r.status);
        expect(order.indexOf("outdated")).toBeLessThan(
          order.indexOf("damaged"),
        );
        expect(order.indexOf("damaged")).toBeLessThan(order.indexOf("partial"));
        expectSortedByStatusThenName(rows);
      });

      it("prints a Repair hint naming the damaged pack, after the table", () => {
        const dir = damagedProject();
        const lines = listLines(["--list-packs", dir]);
        const repair = lines.filter((l) => l.startsWith("Repair:"));
        expect(repair).toEqual([
          `Repair:  npx @monte3l/groundwork ${dir} --add-pack licensing --reinstall`,
        ]);
        expect(lines.indexOf(repair[0] ?? "")).toBeGreaterThan(
          lines.findIndex((l) => l.startsWith("licensing ")),
        );
      });

      it("names only the first damaged pack in table order when several are damaged", () => {
        const dir = damagedProject(["licensing", "statusline"]);
        rmSync(join(dir, ".claude", "hooks", "statusline.mjs"));
        const rows = parseTable(listLines(["--list-packs", dir]));
        expect(rowOf(rows, "licensing").status).toBe("damaged");
        expect(rowOf(rows, "statusline").status).toBe("damaged");
        const repair = listLines(["--list-packs", dir]).filter((l) =>
          l.startsWith("Repair:"),
        );
        expect(repair).toEqual([
          `Repair:  npx @monte3l/groundwork ${dir} --add-pack licensing --reinstall`,
        ]);
      });

      it("prints no Repair hint when nothing is damaged", () => {
        const dir = bootstrapProject(["licensing"]);
        writeLedger(dir, [
          { name: "licensing", cliVersion: resolveCliVersion() },
        ]);
        expect(
          listLines(["--list-packs", dir]).some((l) => l.startsWith("Repair:")),
        ).toBe(false);
      });

      it("keeps the Add one: hint too when a pack is also not installed", () => {
        const dir = damagedProject();
        const lines = listLines(["--list-packs", dir]);
        expect(lines.some((l) => l.startsWith("Add one:"))).toBe(true);
        expect(lines.some((l) => l.startsWith("Repair:"))).toBe(true);
      });

      it("keeps harness-extras installed, with no Repair line, when the ledger records inject-decision-gate.mjs as dropped", () => {
        const dir = bootstrapProject(["harness-extras"]);
        const guard = ".claude/hooks/inject-decision-gate.mjs";
        rmSync(join(dir, guard));
        writeLedger(dir, [
          {
            name: "harness-extras",
            dropped: [{ path: guard, reason: "the project keeps no agents" }],
          },
        ]);
        const lines = listLines(["--list-packs", dir]);
        expect(rowOf(parseTable(lines), "harness-extras").status).toBe(
          "installed",
        );
        expect(lines.some((l) => l.startsWith("Repair:"))).toBe(false);
      });
    });

    describe("the Add one: hint", () => {
      it("follows a blank line, names the directory as typed, and comes after the table", () => {
        const dir = bootstrapProject(["licensing"]);
        const lines = listLines(["--list-packs", dir]);
        const at = lines.findIndex((l) => l.startsWith("Add one:"));
        expect(lines[at]).toBe(
          `Add one:  npx @monte3l/groundwork ${dir} --add-pack <name>`,
        );
        expect(lines[at - 1]).toBe("");
        expect(lines.at(-1)).toBe(lines[at]);
      });

      it("is omitted when no pack is not installed", () => {
        const dir = bootstrapProject(listPackNames());
        writeLedger(
          dir,
          listPackNames().map((name) => ({ name })),
        );
        const lines = listLines(["--list-packs", dir]);
        const rows = parseTable(lines);
        expect(rows.every((r) => r.status === "installed")).toBe(true);
        expect(lines.some((l) => l.startsWith("Add one:"))).toBe(false);
      });

      it("is omitted when every pack is undetermined", () => {
        const dir = bootstrapProject([]);
        writeFileSync(join(dir, ".claude", "settings.json"), "{ broken");
        const lines = listLines(["--list-packs", dir]);
        expect(
          parseTable(lines).some((r) => r.status === "not installed"),
        ).toBe(false);
        expect(lines.some((l) => l.startsWith("Add one:"))).toBe(false);
      });
    });

    it("prints undetermined notes last, as note: lines, and never claims not installed", () => {
      const dir = bootstrapProject([]);
      writeFileSync(join(dir, ".claude", "settings.json"), "{ broken");
      const lines = listLines(["--list-packs", dir]);
      const notes = lines.filter((l) => l.startsWith("note: "));
      expect(notes.length).toBeGreaterThan(0);
      expect(lines.slice(-notes.length)).toEqual(notes);
      const rows = parseTable(lines);
      expect(rowOf(rows, "statusline").status).toBe("undetermined");
      expect(rows.some((r) => r.status === "not installed")).toBe(false);
    });

    it("prints note: lines after the Add one: hint when both are present", () => {
      const dir = bootstrapProject(["statusline"]);
      writeLedger(dir, [{ name: "statusline", ...STALE }]);
      const lines = listLines(["--list-packs", dir]);
      const addAt = lines.findIndex((l) => l.startsWith("Add one:"));
      const noteAt = lines.findIndex((l) => l.startsWith("note: "));
      expect(addAt).toBeGreaterThan(0);
      expect(noteAt).toBeGreaterThan(addAt);
      expect(lines.at(-1)).toMatch(/^note: /);
    });

    it("is strictly read-only: the tree is byte- and mtime-identical afterwards", () => {
      const dir = bootstrapProject(["licensing"]);
      const before = snapshot(dir);
      listLines(["--list-packs", dir]);
      expect(snapshot(dir)).toEqual(before);
      expect(existsSync(join(dir, ".groundwork"))).toBe(false);
    });

    describe("project-controlled .groundwork entry names", () => {
      function printed(argv: string[]): string {
        const logSpy = vi
          .spyOn(console, "log")
          .mockImplementation(() => undefined);
        try {
          main(argv);
          return logSpy.mock.calls.map(([line]) => String(line)).join("\n");
        } finally {
          logSpy.mockRestore();
        }
      }

      function projectWithHostileEntries(): string {
        const dir = join(targetDir, "hostile");
        const groundwork = join(dir, ".groundwork");
        mkdirSync(groundwork, { recursive: true });
        try {
          mkdirSync(join(groundwork, ".packs-\u001b[31mEVIL\u0007x"));
          mkdirSync(join(groundwork, ".baseline-a\rFAKE: line"));
        } catch (error) {
          throw new Error(
            "this platform cannot create directory names with control characters; skip",
            { cause: error },
          );
        }
        return dir;
      }

      it("prints no raw ESC, BEL or CR from an entry name, shows the escaped name, and still lists packs", () => {
        const dir = projectWithHostileEntries();
        const output = printed(["--list-packs", dir]);

        expect(output).not.toContain("\u001b");
        expect(output).not.toContain("\u0007");
        expect(output).not.toContain("\r");
        expect(output).toContain("\\x1b[31mEVIL\\x07x");
        for (const name of listPackNames()) {
          expect(output).toMatch(new RegExp(`^${name} `, "m"));
        }
      });
    });

    it("throws CliUsageError naming a missing directory", () => {
      const missing = join(targetDir, "does-not-exist");
      expect(() => main(["--list-packs", missing])).toThrow(CliUsageError);
      expect(() => main(["--list-packs", missing])).toThrow(missing);
      expect(existsSync(missing)).toBe(false);
    });

    it("throws CliUsageError naming a path that is a file, not a directory", () => {
      const file = join(targetDir, "a-file");
      writeFileSync(file, "x");
      expect(() => main(["--list-packs", file])).toThrow(CliUsageError);
      expect(() => main(["--list-packs", file])).toThrow(file);
    });

    it("keeps the 'is not an existing directory' wording for a missing path", () => {
      const missing = join(targetDir, "does-not-exist");
      expect(() => main(["--list-packs", missing])).toThrow(
        /is not an existing directory/,
      );
    });

    describe.skipIf(chmodIneffective)(
      "a stat failure that is not absence",
      () => {
        let locked: string;

        afterEach(() => {
          chmodSync(locked, 0o755);
        });

        it("throws CliUsageError naming the path and the errno code, with the cause", () => {
          locked = join(targetDir, "locked");
          mkdirSync(join(locked, "proj"), { recursive: true });
          const inside = join(locked, "proj");
          chmodSync(locked, 0o000);
          let thrown: unknown;
          try {
            main(["--list-packs", inside]);
          } catch (error) {
            thrown = error;
          }
          expect(thrown).toBeInstanceOf(CliUsageError);
          const message = (thrown as Error).message;
          expect(message).toContain(inside);
          expect(message).toContain("EACCES");
          expect((thrown as Error).cause).toBeInstanceOf(Error);
        });
      },
    );
  });
});

describe("main -- fresh mode records a lock, a base snapshot and a ledger", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "main-run-lock-"));
    gitInitMock.mockClear();
    runInstallMock.mockClear();
    installCustomizeSkillMock.mockClear();
    // The mocked installer writes one real skill file, as the real one would.
    installCustomizeSkillMock.mockImplementation((dir: string = "") => {
      const rel = join(".claude", "skills", "customize", "SKILL.md");
      mkdirSync(join(dir, ".claude", "skills", "customize"), {
        recursive: true,
      });
      writeFileSync(join(dir, rel), "# skill\n");
      return { filesWritten: [rel] };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    installCustomizeSkillMock.mockReset();
    installCustomizeSkillMock.mockImplementation(installRealisticSkill);
    rmSync(root, { recursive: true, force: true });
  });

  const sha = (bytes: Buffer | string): string =>
    createHash("sha256").update(bytes).digest("hex");

  function readJson(path: string): Record<string, unknown> {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  }

  interface LockEntry {
    path: string;
    source: string;
    baseSha256: string | null;
    status: string;
  }

  it("writes the lock with core, pack and skill entries whose digests match the files on disk, plus a byte-identical .base copy of each", () => {
    const target = join(root, "p");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    main([target, "--name", "acme", "--pack", "quality", "--skip-install"]);

    const lockText = readFileSync(
      join(target, ".groundwork", "groundwork.lock.json"),
      "utf8",
    );
    expect(lockText.endsWith("}\n")).toBe(true);
    const lock = JSON.parse(lockText) as Record<string, unknown>;
    expect(lock["schemaVersion"]).toBe(1);
    expect(lock["kind"]).toBe("m3l-groundwork/lock");
    expect(lock["origin"]).toBe("fresh");
    expect(lock["via"]).toBe("fresh");
    expect(typeof lock["baseVersion"]).toBe("string");
    expect(Number.isNaN(Date.parse(lock["updatedAt"] as string))).toBe(false);
    expect(lock["skip"]).toEqual(["README.md"]);
    expect(lock["tokens"]).toMatchObject({ PROJECT_NAME: "acme" });

    const files = lock["files"] as LockEntry[];
    const paths = files.map((f) => f.path);
    expect(paths).toEqual([...paths].sort());
    expect(new Set(paths).size).toBe(paths.length);
    const byPath = new Map(files.map((f) => [f.path, f]));
    expect(byPath.get("package.json")?.source).toBe("core");
    expect(byPath.get("bin/check-file-budget.mjs")?.source).toBe(
      "pack:quality",
    );
    expect(byPath.get(".claude/skills/customize/SKILL.md")?.source).toBe(
      "skill",
    );
    // Merged by the pack, still the baseline's file.
    expect(byPath.get(".claude/settings.json")?.source).toBe("core");

    for (const f of files) {
      expect(f.status).toBe("installed");
      const onDisk = readFileSync(join(target, f.path));
      expect(f.baseSha256, f.path).toBe(sha(onDisk));
      const base = readFileSync(
        join(target, ".groundwork", "base", `${f.path}.base`),
      );
      expect(base.equals(onDisk), f.path).toBe(true);
    }
    expect(paths.some((p) => p.startsWith(".groundwork/"))).toBe(false);

    expect(
      log.mock.calls.some((c) => String(c[0]).includes("groundwork.lock.json")),
    ).toBe(true);
  });

  it("writes the ledger for each --pack: via fresh, manifest digest, file digests, applied wiring, nothing dropped", () => {
    const target = join(root, "p");
    vi.spyOn(console, "log").mockImplementation(() => {});
    main([target, "--pack", "quality", "--skip-install"]);

    const ledger = readJson(
      join(target, ".groundwork", "installed-packs.json"),
    );
    expect(ledger["schemaVersion"]).toBe(1);
    const packs = ledger["packs"] as Record<string, unknown>[];
    expect(packs).toHaveLength(1);
    const entry = packs[0] as Record<string, unknown>;
    expect(entry["name"]).toBe("quality");
    expect(entry["via"]).toBe("fresh");
    expect(typeof entry["cliVersion"]).toBe("string");
    expect(Number.isNaN(Date.parse(entry["installedAt"] as string))).toBe(
      false,
    );
    const manifest = loadPack("quality").manifest;
    expect(entry["manifestSha256"]).toBe(packManifestSha256(manifest));
    const files = entry["files"] as { path: string; sha256: string }[];
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(f.sha256).toBe(sha(readFileSync(join(target, f.path))));
    }
    expect(files.map((f) => f.path)).toContain("bin/check-file-budget.mjs");
    const wiring = entry["wiring"] as { applied: string[]; skipped: string[] };
    expect(wiring.skipped).toEqual([]);
    expect(wiring.applied.some((a) => a.startsWith("verifySteps:"))).toBe(true);
    expect(entry["dropped"]).toEqual([]);
  });

  it("writes a lock and base snapshot but NO ledger when no --pack is given", () => {
    const target = join(root, "p");
    vi.spyOn(console, "log").mockImplementation(() => {});
    main([target, "--skip-install"]);
    expect(
      existsSync(join(target, ".groundwork", "groundwork.lock.json")),
    ).toBe(true);
    expect(
      existsSync(join(target, ".groundwork", "base", "package.json.base")),
    ).toBe(true);
    expect(
      existsSync(join(target, ".groundwork", "installed-packs.json")),
    ).toBe(false);
  });

  it("records before git init", () => {
    const target = join(root, "p");
    vi.spyOn(console, "log").mockImplementation(() => {});
    gitInitMock.mockImplementationOnce(() => {
      expect(
        existsSync(join(target, ".groundwork", "groundwork.lock.json")),
      ).toBe(true);
    });
    main([target, "--skip-install"]);
    expect(gitInitMock).toHaveBeenCalledTimes(1);
  });

  it("reports a lock write failure like the skill-install failure: names the cause, says to re-run --fresh --force, skips git", () => {
    const target = join(root, "p");
    vi.spyOn(console, "log").mockImplementation(() => {});
    // After the pre-flight passed, a regular file at .groundwork makes the
    // lock write fail.
    installCustomizeSkillMock.mockImplementationOnce((dir: string = "") => {
      writeFileSync(join(dir, ".groundwork"), "not a directory");
      return { filesWritten: [] };
    });
    let thrown: unknown;
    try {
      main([target, "--skip-install"]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(CliUsageError);
    expect((thrown as Error).cause).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toContain(target);
    expect(message.toLowerCase()).toContain("lock");
    expect(message).toContain("--fresh --force");
    expect(message).toContain("a plain re-run adopts it");
    expect(existsSync(join(target, "package.json"))).toBe(true);
    expect(gitInitMock).not.toHaveBeenCalled();
  });

  it("refuses a symlinked .groundwork in a --force target before any write", () => {
    const target = join(root, "p");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(target);
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(target, ".groundwork"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(() =>
      main([target, "--skip-install", "--force", "--fresh"]),
    ).toThrow(/symlink/i);
    expect(existsSync(join(target, "package.json"))).toBe(false);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(readdirSync(target)).toEqual([".groundwork"]);
    expect(installCustomizeSkillMock).not.toHaveBeenCalled();
  });
});
