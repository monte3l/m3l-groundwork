// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Fresh mode's consolidated "pack setup required" block (the `setupSteps`
 * pack manifest field). git.js is mocked as in
 * main-run.test.ts; packs.js wraps the real `loadPack`, injecting fixture
 * `setupSteps` for the names in `injectedSteps` so multi-pack ordering is
 * reachable (the real packs root cannot be injected into `main()`, and only
 * `publishing` and `licensing` really declare steps). With `injectedSteps` empty, the real
 * manifests pass through untouched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as PacksModule from "../src/packs.js";

const gitInitMock = vi.fn();
const runInstallMock = vi.fn();

const { injectedSteps } = vi.hoisted(() => ({
  injectedSteps: new Map<string, string[]>(),
}));

vi.mock("../src/git.js", () => ({
  gitInit: gitInitMock,
  runInstall: runInstallMock,
}));
vi.mock("../src/packs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PacksModule>();
  return {
    ...actual,
    loadPack: (...args: Parameters<typeof actual.loadPack>) => {
      const pack = actual.loadPack(...args);
      const steps = injectedSteps.get(pack.manifest.name);
      return steps === undefined
        ? pack
        : { ...pack, manifest: { ...pack.manifest, setupSteps: steps } };
    },
  };
});

const { main } = await import("../src/main.js");

/** publishing's setupSteps, as printed (two-space indent), in order. */
const PUBLISHING_COMMANDS = ["  pnpm add -D @changesets/cli"];

/** licensing's setupSteps, as printed (two-space indent), in order. */
const LICENSING_COMMANDS = [
  "  git add -A",
  "  node bin/check-license-headers.mjs --fix",
  "  git add -A",
];

// eslint-disable-next-line no-control-regex -- stripping ANSI colour escapes from painted output
const ANSI = /\u001b\[[0-9;]*m/g;

describe("fresh mode: pack setupSteps block", () => {
  let targetDir: string;
  /** Everything printed before the plugin install block. */
  let lines: string[];
  /** The plugin install block ("next, in <dir>:" to the end), or [] when none was printed. */
  let pluginBlock: string[];

  /** Splits the output at the plugin install block, which closes a successful run. */
  function splitOutput(all: string[]): void {
    const at = all.findIndex((line) => line.startsWith("next, in "));
    lines = at < 0 ? all : all.slice(0, at);
    pluginBlock = at < 0 ? [] : all.slice(at);
  }

  const expectedPluginBlock = (): string[] => [
    `next, in ${targetDir}:`,
    "  claude plugin marketplace add monte3l/m3l-plugins",
    "  claude plugin install groundwork@monte3l --scope project",
    "then open it in Claude Code and run /groundwork:customize",
    "no guard hook runs in this project until the plugin is installed",
  ];

  /** Every console.log call, ANSI-stripped, split into physical lines. */
  function runFresh(args: string[]): void {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    main([targetDir, ...args]);
    splitOutput(
      logSpy.mock.calls
        .flatMap((call) => String(call[0]).replace(ANSI, "").split("\n"))
        .filter((line) => line.length > 0),
    );
  }

  /** Like runFresh, but for a run that must throw; returns the thrown error. */
  function runFreshFailing(args: string[]): unknown {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    let thrown: unknown;
    try {
      main([targetDir, ...args]);
    } catch (error) {
      thrown = error;
    }
    splitOutput(
      logSpy.mock.calls
        .flatMap((call) => String(call[0]).replace(ANSI, "").split("\n"))
        .filter((line) => line.length > 0),
    );
    return thrown;
  }

  const headingCount = (): number =>
    lines.filter((line) => line.includes("pnpm verify")).length;

  const readyIndex = (): number =>
    lines.findIndex((line) => line.includes("is ready at"));

  beforeEach(() => {
    targetDir = join(mkdtempSync(join(tmpdir(), "main-setup-")), "proj");
    gitInitMock.mockReset();
    runInstallMock.mockReset();
    injectedSteps.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(join(targetDir, ".."), { recursive: true, force: true });
  });

  it("prints, after the ready line, a setup heading naming the target dir, the pack, and each publishing command indented by two spaces", () => {
    runFresh(["--skip-install", "--pack", "publishing"]);

    const ready = readyIndex();
    expect(ready).toBeGreaterThanOrEqual(0);
    const after = lines.slice(ready + 1);
    const heading = after.findIndex(
      (line) => line.includes("pnpm verify") && line.includes(targetDir),
    );
    expect(heading).toBeGreaterThanOrEqual(0);
    const packLine = after.findIndex(
      (line, i) => i > heading && line.includes("publishing"),
    );
    expect(packLine).toBeGreaterThan(heading);
    expect(after.slice(packLine + 1)).toEqual([...PUBLISHING_COMMANDS]);
  });

  it("still prints the block when installing dependencies (no --skip-install)", () => {
    runFresh(["--pack", "publishing"]);

    expect(runInstallMock).toHaveBeenCalledWith(targetDir);
    expect(lines).toContain("  pnpm add -D @changesets/cli");
    expect(readyIndex()).toBeLessThan(
      lines.indexOf("  pnpm add -D @changesets/cli"),
    );
  });

  it("prints nothing extra when the installed pack declares no setupSteps: only the plugin install block follows the ready line", () => {
    runFresh(["--skip-install", "--pack", "harness-extras"]);

    expect(readyIndex()).toBe(lines.length - 1);
    expect(lines.some((line) => line.includes("pnpm verify"))).toBe(false);
    expect(pluginBlock).toEqual(expectedPluginBlock());
  });

  it("prints nothing extra when no --pack is given: only the plugin install block follows the ready line", () => {
    runFresh(["--skip-install"]);

    expect(readyIndex()).toBe(lines.length - 1);
    expect(lines.some((line) => line.includes("pnpm verify"))).toBe(false);
    expect(pluginBlock).toEqual(expectedPluginBlock());
  });

  it("does not mention a pack without setupSteps installed beside one that has them", () => {
    runFresh([
      "--skip-install",
      "--pack",
      "harness-extras",
      "--pack",
      "publishing",
    ]);

    const after = lines.slice(readyIndex() + 1);
    expect(after.some((line) => line.includes("publishing"))).toBe(true);
    expect(after.some((line) => line.includes("harness-extras"))).toBe(false);
  });

  it("lists each pack with steps in install order, one consolidated heading, commands under their own pack", () => {
    injectedSteps.set("quality", ["echo quality-1", "echo quality-2"]);
    // parseArgs sorts and de-duplicates --pack values, so packs install
    // alphabetically (publishing before quality) whatever the request order;
    // requesting quality first proves the request order does not decide it.
    runFresh(["--skip-install", "--pack", "quality", "--pack", "publishing"]);

    const after = lines.slice(readyIndex() + 1);
    expect(after.filter((line) => line.includes("pnpm verify"))).toHaveLength(
      1,
    );
    const p = after.findIndex((line) => line.includes("publishing"));
    const p1 = after.indexOf("  pnpm add -D @changesets/cli");
    const q = after.findIndex((line) => line.includes("quality"));
    const q1 = after.indexOf("  echo quality-1");
    const q2 = after.indexOf("  echo quality-2");
    expect(p).toBeGreaterThanOrEqual(0);
    expect([p, p1, q, q1, q2]).toEqual(
      [p, p1, q, q1, q2].toSorted((a, b) => a - b),
    );
    expect(new Set([p, p1, q, q1, q2]).size).toBe(5);
  });

  it("prints licensing's three backfill commands, in order, under its own pack line", () => {
    runFresh(["--skip-install", "--pack", "licensing"]);

    const after = lines.slice(readyIndex() + 1);
    const packLine = after.findIndex((line) => line.includes("licensing"));
    expect(packLine).toBeGreaterThanOrEqual(0);
    expect(after.slice(packLine + 1)).toEqual(LICENSING_COMMANDS);
  });

  it("keeps each pack's commands contiguous under its own heading when licensing, publishing and quality are installed together (alphabetical install order)", () => {
    injectedSteps.set("quality", ["echo quality-1"]);
    runFresh([
      "--skip-install",
      "--pack",
      "quality",
      "--pack",
      "publishing",
      "--pack",
      "licensing",
    ]);

    const after = lines.slice(readyIndex() + 1);
    expect(after.filter((line) => line.includes("pnpm verify"))).toHaveLength(
      1,
    );
    const l = after.findIndex((line) => line.includes("licensing"));
    const p = after.findIndex((line) => line.includes("publishing"));
    const q = after.findIndex((line) => line.includes("quality"));
    expect(l).toBeGreaterThanOrEqual(0);
    expect(l).toBeLessThan(p);
    expect(p).toBeLessThan(q);
    expect(after.slice(l + 1, p)).toEqual(LICENSING_COMMANDS);
    expect(after.slice(p + 1, q)).toEqual(PUBLISHING_COMMANDS);
    expect(after.slice(q + 1)).toEqual(["  echo quality-1"]);
  });

  it("prints the same block whichever order the packs are requested in", () => {
    injectedSteps.set("quality", ["echo quality-1"]);
    // The block embeds the target dir, so normalise it before comparing.
    const block = (): string[] =>
      lines
        .slice(readyIndex() + 1)
        .map((line) => line.replaceAll(targetDir, "<target>"));

    runFresh(["--skip-install", "--pack", "publishing", "--pack", "quality"]);
    const forward = block();

    // Drop the first run's console spy, or its calls leak into the second.
    vi.restoreAllMocks();
    const firstDir = targetDir;
    targetDir = join(firstDir, "..", "proj-reversed");
    runFresh(["--skip-install", "--pack", "quality", "--pack", "publishing"]);
    const reversed = block();

    expect(reversed).toEqual(forward);
    expect(forward.indexOf("  pnpm add -D @changesets/cli")).toBeGreaterThan(
      -1,
    );
    expect(forward.indexOf("  pnpm add -D @changesets/cli")).toBeLessThan(
      forward.indexOf("  echo quality-1"),
    );
  });
  describe("failure paths", () => {
    it("prints the block once, before throwing, when runInstall fails", () => {
      runInstallMock.mockImplementation(() => {
        throw new Error("pnpm exploded");
      });

      const thrown = runFreshFailing(["--pack", "publishing"]);

      expect(thrown).toBeInstanceOf(Error);
      expect(headingCount()).toBe(1);
      const heading = lines.findIndex((line) => line.includes("pnpm verify"));
      const packLine = lines.findIndex(
        (line, i) => i > heading && line.includes("publishing"),
      );
      expect(packLine).toBeGreaterThan(heading);
      expect(lines.slice(packLine + 1)).toEqual(PUBLISHING_COMMANDS);
      expect(lines.some((line) => line.includes("is ready at"))).toBe(false);
    });

    it("prints the block once, before throwing, when gitInit fails (runInstall never runs)", () => {
      gitInitMock.mockImplementation(() => {
        throw new Error("git exploded");
      });

      const thrown = runFreshFailing(["--pack", "publishing"]);

      expect((thrown as Error).message).toContain("git init failed");
      expect(runInstallMock).not.toHaveBeenCalled();
      expect(headingCount()).toBe(1);
      const heading = lines.findIndex((line) => line.includes("pnpm verify"));
      const packLine = lines.findIndex(
        (line, i) => i > heading && line.includes("publishing"),
      );
      expect(lines.slice(packLine + 1)).toEqual(PUBLISHING_COMMANDS);
    });

    it("prints no setup heading when runInstall fails and no installed pack has setupSteps", () => {
      runInstallMock.mockImplementation(() => {
        throw new Error("pnpm exploded");
      });

      const thrown = runFreshFailing(["--pack", "harness-extras"]);

      expect(runInstallMock).toHaveBeenCalledWith(targetDir);
      expect((thrown as Error).message).toContain(
        "run `pnpm install` there yourself",
      );
      expect(headingCount()).toBe(0);
    });

    it("prints no setup heading when gitInit fails and no installed pack has setupSteps", () => {
      gitInitMock.mockImplementation(() => {
        throw new Error("git exploded");
      });

      const thrown = runFreshFailing([]);

      expect((thrown as Error).message).toContain("git init failed");
      expect(runInstallMock).not.toHaveBeenCalled();
      expect(headingCount()).toBe(0);
    });

    it("prints the plugin install block after the pack setup block, never before it", () => {
      runFresh(["--skip-install", "--pack", "publishing"]);

      expect(lines.at(-1)).toBe("  pnpm add -D @changesets/cli");
      expect(pluginBlock).toEqual(expectedPluginBlock());
    });

    it("prints the setup block and the plugin install block once each, before the error, when git init fails", () => {
      gitInitMock.mockImplementation(() => {
        throw new Error("git exploded");
      });

      const thrown = runFreshFailing(["--pack", "publishing"]);

      expect(thrown).toBeInstanceOf(Error);
      expect(headingCount()).toBe(1);
      expect(lines).toContain("  pnpm add -D @changesets/cli");
      expect(pluginBlock).toEqual(expectedPluginBlock());
    });

    it("prints the setup block and the plugin install block once each, before the error, when the package install fails", () => {
      runInstallMock.mockImplementation(() => {
        throw new Error("pnpm exploded");
      });

      const thrown = runFreshFailing(["--pack", "publishing"]);

      expect(thrown).toBeInstanceOf(Error);
      expect(headingCount()).toBe(1);
      expect(lines).toContain("  pnpm add -D @changesets/cli");
      expect(pluginBlock).toEqual(expectedPluginBlock());
    });
  });
});
