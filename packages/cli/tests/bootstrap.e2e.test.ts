// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The end-to-end acceptance test: actually bootstrap a throwaway project
 * into a temp directory with the built CLI and run its real scripts. No
 * mocks -- this is what "the CLI works" has to mean.
 */
import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const binPath = join(here, "..", "bin", "m3l-groundwork.mjs");

describe("bootstrap end-to-end", () => {
  it("emits a project whose own install, lint, typecheck, and test pass", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "m3l-groundwork-e2e-"));
    try {
      execFileSync(
        "node",
        [binPath, targetDir, "--name", "e2e-test-project", "--skip-install"],
        { stdio: "inherit" },
      );

      expect(existsSync(join(targetDir, "package.json"))).toBe(true);
      expect(existsSync(join(targetDir, ".git"))).toBe(true);
      // The groundwork plugin ships /customize and the guards: a fresh project
      // holds no copy of either, names the plugin, and registers only
      // post-edit-verify.
      expect(
        existsSync(join(targetDir, ".claude", "skills", "customize")),
      ).toBe(false);
      expect(
        readdirSync(join(targetDir, ".claude", "hooks")).filter((f) =>
          f.startsWith("guard-"),
        ),
      ).toEqual([]);
      const settings = JSON.parse(
        readFileSync(join(targetDir, ".claude", "settings.json"), "utf8"),
      ) as {
        enabledPlugins: Record<string, boolean>;
        extraKnownMarketplaces: Record<string, unknown>;
        hooks: Record<string, { hooks: { args?: string[] }[] }[]>;
      };
      expect(settings.enabledPlugins["groundwork@monte3l"]).toBe(true);
      expect(settings.extraKnownMarketplaces["monte3l"]).toEqual({
        source: { source: "github", repo: "monte3l/m3l-plugins" },
      });
      expect(Object.keys(settings.hooks)).toEqual(["PostToolUse"]);
      // Only the script paths: the args also carry flags such as --phase=fast.
      const registered = new Set(
        Object.values(settings.hooks)
          .flat()
          .flatMap((entry) => entry.hooks.flatMap((h) => h.args ?? []))
          .filter((arg) => arg.endsWith(".mjs")),
      );
      expect([...registered]).toEqual([
        "${CLAUDE_PROJECT_DIR}/.claude/hooks/post-edit-verify.mjs",
      ]);

      // A warm pnpm store makes this fast and avoids registry flakiness in
      // a constrained network environment; the store itself still needs to
      // have every dependency this project's package.json names.
      execFileSync("pnpm", ["install", "--prefer-offline"], {
        cwd: targetDir,
        stdio: "inherit",
      });

      // `prepare` installed the git hooks, and running it again is a no-op.
      for (const hook of ["pre-commit", "commit-msg", "pre-push"]) {
        expect(existsSync(join(targetDir, ".git", "hooks", hook))).toBe(true);
      }
      const again = spawnSync("pnpm", ["run", "prepare"], {
        cwd: targetDir,
        encoding: "utf8",
      });
      expect(again.status).toBe(0);
      expect(again.stdout).toContain("already current");

      // The emitted project's own gate, not a re-derivation of it here --
      // if this passes, the baseline genuinely works standalone.
      execFileSync("pnpm", ["verify"], { cwd: targetDir, stdio: "inherit" });
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });

  it("records a lock, a base snapshot and a ledger that match what was bootstrapped", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "m3l-groundwork-lock-e2e-"));
    try {
      execFileSync(
        "node",
        [
          binPath,
          targetDir,
          "--name",
          "lock-e2e",
          "--pack",
          "quality",
          "--pack",
          "statusline",
          "--skip-install",
        ],
        { stdio: "pipe" },
      );
      const sha = (bytes: Buffer): string =>
        createHash("sha256").update(bytes).digest("hex");
      const groundwork = join(targetDir, ".groundwork");
      expect(readdirSync(groundwork).sort()).toEqual([
        "base",
        "groundwork.lock.json",
        "installed-packs.json",
      ]);

      const lock = JSON.parse(
        readFileSync(join(groundwork, "groundwork.lock.json"), "utf8"),
      ) as {
        schemaVersion: number;
        kind: string;
        origin: string;
        via: string;
        files: {
          path: string;
          source: string;
          baseSha256: string | null;
          status: string;
        }[];
      };
      expect(lock.schemaVersion).toBe(1);
      expect(lock.kind).toBe("m3l-groundwork/lock");
      expect(lock.origin).toBe("fresh");
      expect(lock.via).toBe("fresh");
      expect(lock.files.find((f) => f.path === "package.json")?.source).toBe(
        "core",
      );
      const sources = new Set(lock.files.map((f) => f.source));
      expect(sources).not.toContain("skill");
      expect(sources).toContain("pack:quality");
      expect(sources).toContain("pack:statusline");
      for (const f of lock.files) {
        expect(f.status).toBe("installed");
        const projectBytes = readFileSync(join(targetDir, f.path));
        const baseBytes = readFileSync(
          join(groundwork, "base", `${f.path}.base`),
        );
        expect(f.baseSha256, f.path).toBe(sha(projectBytes));
        expect(sha(baseBytes), f.path).toBe(f.baseSha256);
      }

      // Nothing under base/ may carry a lintable extension, and no staged
      // file may exist anywhere in the project.
      const walk = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
        );
      for (const file of walk(join(groundwork, "base"))) {
        expect(file.endsWith(".base"), file).toBe(true);
      }
      expect(
        walk(targetDir).filter(
          (f) =>
            !f.includes(`${join(targetDir, ".git")}/`) && f.endsWith(".staged"),
        ),
      ).toEqual([]);

      const ledger = JSON.parse(
        readFileSync(join(groundwork, "installed-packs.json"), "utf8"),
      ) as { schemaVersion: number; packs: Record<string, unknown>[] };
      expect(ledger.schemaVersion).toBe(1);
      expect(ledger.packs.map((p) => p["name"]).sort()).toEqual([
        "quality",
        "statusline",
      ]);
      for (const entry of ledger.packs) {
        expect(entry["via"]).toBe("fresh");
        expect(entry["manifestSha256"]).toMatch(/^[0-9a-f]{64}$/);
      }

      const listing = execFileSync(
        "node",
        [binPath, "--list-packs", targetDir],
        {
          encoding: "utf8",
        },
      );
      for (const name of ["quality", "statusline"]) {
        const line =
          listing.split("\n").find((l) => l.startsWith(`${name} `)) ?? "";
        expect(line, name).toMatch(new RegExp(`^${name} +installed +\\S`));
        expect(line, name).not.toContain("[installed]");
        expect(line, name).not.toContain("ledger");
      }
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });

  // The guards run from the groundwork plugin, not from the project. Run the
  // plugin's own hook files against a bootstrapped project the way Claude Code
  // does: the payload on stdin, CLAUDE_PLUGIN_ROOT and CLAUDE_PROJECT_DIR set.
  describe("the plugin's guards in a bootstrapped project", () => {
    const pluginRoot = join(here, "..", "..", "plugin");

    function runHook(
      hook: string,
      projectDir: string,
      toolInput: Record<string, string>,
      toolName = "Write",
    ): { status: number | null; stderr: string } {
      const result = spawnSync("node", [join(pluginRoot, "hooks", hook)], {
        cwd: projectDir,
        encoding: "utf8",
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: toolName,
          tool_input: toolInput,
          cwd: projectDir,
        }),
        env: {
          ...process.env,
          CLAUDE_PLUGIN_ROOT: pluginRoot,
          CLAUDE_PROJECT_DIR: projectDir,
        },
      });
      return { status: result.status, stderr: result.stderr };
    }

    it("blocks and allows through guard-secret-writes, guard-protected-paths and guard-branch-isolation", () => {
      const targetDir = mkdtempSync(
        join(tmpdir(), "m3l-groundwork-guards-e2e-"),
      );
      try {
        execFileSync(
          "node",
          [binPath, targetDir, "--name", "guards-e2e", "--skip-install"],
          { stdio: "pipe" },
        );
        // Built from parts at run time: no secret-shaped literal in this file.
        const awsKey = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");

        // guard-secret-writes
        const secretFile = join(targetDir, ".env");
        const dotenv = runHook("guard-secret-writes.mjs", targetDir, {
          file_path: secretFile,
          content: "SOME_SETTING=1\n",
        });
        expect(dotenv.status, dotenv.stderr).toBe(2);
        const shaped = runHook("guard-secret-writes.mjs", targetDir, {
          file_path: join(targetDir, "notes.txt"),
          content: `aws_access_key_id = ${awsKey}\n`,
        });
        expect(shaped.status, shaped.stderr).toBe(2);
        const benign = runHook("guard-secret-writes.mjs", targetDir, {
          file_path: join(targetDir, "notes.txt"),
          content: "just some notes\n",
        });
        expect(benign.status, benign.stderr).toBe(0);

        // guard-protected-paths: generated output is off limits.
        const generated = runHook("guard-protected-paths.mjs", targetDir, {
          file_path: join(targetDir, "dist", "index.js"),
          content: "x\n",
        });
        expect(generated.status, generated.stderr).toBe(2);
        const source = runHook("guard-protected-paths.mjs", targetDir, {
          file_path: join(targetDir, "notes.txt"),
          content: "x\n",
        });
        expect(source.status, source.stderr).toBe(0);

        // guard-branch-isolation: a src/ write is refused on main only.
        const srcFile = join(targetDir, "src", "index.ts");
        // The guard reads `git rev-parse --abbrev-ref HEAD`, which needs a commit.
        const git = (...args: string[]): void => {
          execFileSync("git", args, { cwd: targetDir, stdio: "pipe" });
        };
        git("add", "-A");
        git(
          "-c",
          "commit.gpgsign=false",
          "-c",
          "user.name=e2e",
          "-c",
          "user.email=e2e@example.invalid",
          "-c",
          "core.hooksPath=/dev/null",
          "commit",
          "-q",
          "-m",
          "init",
        );
        git("branch", "-M", "main");
        const onMain = runHook("guard-branch-isolation.mjs", targetDir, {
          file_path: srcFile,
          content: "export {};\n",
        });
        expect(onMain.status, onMain.stderr).toBe(2);
        const docsOnMain = runHook("guard-branch-isolation.mjs", targetDir, {
          file_path: join(targetDir, "notes.txt"),
          content: "x\n",
        });
        expect(docsOnMain.status, docsOnMain.stderr).toBe(0);
        git("checkout", "-q", "-b", "feat/guards-e2e");
        const onFeature = runHook("guard-branch-isolation.mjs", targetDir, {
          file_path: srcFile,
          content: "export {};\n",
        });
        expect(onFeature.status, onFeature.stderr).toBe(0);
      } finally {
        rmSync(targetDir, { recursive: true, force: true });
      }
    });
  });

  // Regression guard for the .groundwork/base/**.base copies: the licensing
  // pack's REUSE.toml must cover them, and the project's .prettierignore must
  // match every tracked file under .groundwork/.
  it("keeps the .groundwork record clear of the license-header and prettier gates", () => {
    const targetDir = mkdtempSync(join(tmpdir(), "m3l-groundwork-gates-e2e-"));
    try {
      execFileSync(
        "node",
        [
          binPath,
          targetDir,
          "--name",
          "gates-e2e",
          "--pack",
          "licensing",
          "--skip-install",
        ],
        { stdio: "pipe" },
      );
      execFileSync("git", ["add", "-A"], { cwd: targetDir, stdio: "pipe" });

      const sha = (file: string): string =>
        createHash("sha256")
          .update(readFileSync(join(targetDir, file)))
          .digest("hex");
      const trackedFiles = (): string[] =>
        execFileSync("git", ["ls-files", ".groundwork"], {
          cwd: targetDir,
          encoding: "utf8",
        })
          .split("\n")
          .filter((line) => line !== "");
      const recordBefore = new Map(trackedFiles().map((f) => [f, sha(f)]));
      expect(recordBefore.size).toBeGreaterThan(0);

      // The pack's setupSteps: a one-time backfill of the baseline's headers.
      const fix = spawnSync(
        "node",
        [join("bin", "check-license-headers.mjs"), "--fix"],
        { cwd: targetDir, encoding: "utf8" },
      );
      expect(fix.status, `${fix.stdout}${fix.stderr}`).toBe(0);
      execFileSync("git", ["add", "-A"], { cwd: targetDir, stdio: "pipe" });

      const gate = spawnSync(
        "node",
        [join("bin", "check-license-headers.mjs")],
        { cwd: targetDir, encoding: "utf8" },
      );
      expect(gate.status, `${gate.stdout}${gate.stderr}`).toBe(0);

      // --fix must not have touched anything under .groundwork/.
      const recordAfter = new Map(trackedFiles().map((f) => [f, sha(f)]));
      expect(recordAfter).toEqual(recordBefore);

      const tracked = execFileSync("git", ["ls-files", ".groundwork"], {
        cwd: targetDir,
        encoding: "utf8",
      })
        .split("\n")
        .filter((line) => line !== "");
      expect(tracked.length).toBeGreaterThan(0);
      const ignoreRules = readFileSync(
        join(targetDir, ".prettierignore"),
        "utf8",
      )
        .split("\n")
        .map((line) => line.trim());
      expect(ignoreRules).toContain(".groundwork/");
      for (const file of tracked) {
        expect(file.startsWith(".groundwork/"), file).toBe(true);
      }
    } finally {
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});
