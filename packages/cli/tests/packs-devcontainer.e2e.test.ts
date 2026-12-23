// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The devcontainer pack's acceptance test: bootstrap a throwaway project with
 * `--pack devcontainer` using the built CLI and confirm it is a pure file drop
 * -- the five files land (devcontainer.json with its project-name token
 * replaced, the rest byte-identical), settings.json and
 * verify-steps.packs.json come through untouched, the CLI prints the pack's
 * setup step, running that step appends the devcontainers and docker entries
 * after the baseline's github-actions one in `.github/dependabot.yml`, and the
 * emitted project's own harness grader passes.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { loadPack } from "../src/packs.js";

const here = dirname(fileURLToPath(import.meta.url));
const binPath = join(here, "..", "bin", "m3l-groundwork.mjs");
const packSourceRoot = join(
  here,
  "..",
  "..",
  "..",
  "templates",
  "packs",
  "devcontainer",
  "files",
);
const PROJECT_NAME = "devcontainer-e2e-project";

describe("devcontainer pack end-to-end", () => {
  it("installs the five files, leaves settings and verify-steps untouched, prints the setup step and passes the emitted harness grader", () => {
    const targetDir = mkdtempSync(
      join(tmpdir(), "m3l-groundwork-devcontainer-e2e-"),
    );
    try {
      const stdout = execFileSync(
        "node",
        [
          binPath,
          targetDir,
          "--name",
          PROJECT_NAME,
          "--skip-install",
          "--pack",
          "devcontainer",
        ],
        { encoding: "utf8" },
      );

      const byteIdentical = [
        join(".devcontainer", "Dockerfile"),
        join(".devcontainer", "devcontainer-lock.json"),
        "mise.toml",
        "mise.lock",
      ];
      for (const relPath of byteIdentical) {
        const emittedPath = join(targetDir, relPath);
        expect(existsSync(emittedPath)).toBe(true);
        expect(readFileSync(emittedPath, "utf8")).toBe(
          readFileSync(join(packSourceRoot, relPath), "utf8"),
        );
      }

      const dcRel = join(".devcontainer", "devcontainer.json");
      const source = readFileSync(join(packSourceRoot, dcRel), "utf8");
      expect(source).toContain("__PROJECT_NAME__");
      expect(readFileSync(join(targetDir, dcRel), "utf8")).toBe(
        source.replaceAll("__PROJECT_NAME__", PROJECT_NAME),
      );

      const settings = JSON.parse(
        readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
      ) as { permissions: { deny: string[] } } & Record<string, unknown>;
      expect(Object.keys(settings)).toEqual([
        "$schema",
        "attribution",
        "permissions",
        "extraKnownMarketplaces",
        "enabledPlugins",
        "hooks",
      ]);
      expect(
        JSON.parse(
          readFileSync(
            join(targetDir, "bin", "lib", "verify-steps.packs.json"),
            "utf8",
          ),
        ),
      ).toEqual([]);

      const step = loadPack("devcontainer").manifest.setupSteps?.[0];
      expect(step).toBeDefined();
      expect(stdout).toContain('pack "devcontainer":');
      expect(stdout).toContain(`  ${step}`);

      // Run the setup step: it appends the two Dependabot entries.
      execFileSync("sh", ["-c", step ?? "false"], { cwd: targetDir });
      const dependabot = readFileSync(
        join(targetDir, ".github", "dependabot.yml"),
        "utf8",
      );
      const ecosystems = [
        ...dependabot.matchAll(/^ {2}- package-ecosystem: "([^"]+)"$/gmu),
      ].map((m) => m[1]);
      expect(ecosystems).toEqual(["github-actions", "devcontainers", "docker"]);
      expect(dependabot).toMatch(
        /^ {2}- package-ecosystem: "devcontainers"\n {4}directory: "\/"$/mu,
      );
      expect(dependabot).toMatch(
        /^ {2}- package-ecosystem: "docker"\n {4}directory: "\/\.devcontainer"$/mu,
      );

      execFileSync("node", ["bin/check-harness.mjs"], {
        cwd: targetDir,
        stdio: "inherit",
      });
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});
