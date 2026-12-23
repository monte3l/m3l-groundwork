// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * What the plugin move changes in `classifyFile` and `classifyProject`: the
 * `.claude/settings.json` merge that ignores the registrations of removed
 * guard hooks, a migration rename whose target upstream does not have, and a
 * lock record of a file gone from both sides.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyFile, classifyProject } from "../src/update-classify.js";
import type { ClassifyProjectInput } from "../src/update-classify.js";
import { buildTheirsTree } from "../src/theirs-tree.js";
import {
  EMPTY_HISTORY,
  TOKENS,
  bootstrapFresh,
  readLockOrThrow,
  readText,
  sha256,
  simulateOlder,
} from "./update-classify-fixtures.js";
import { guardPath } from "./update-plugin-fixtures.js";

const SETTINGS = ".claude/settings.json";
const GUARD = guardPath("guard-js-extension.mjs");
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

let root: string;
let project: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "classify-plugin-"));
  project = join(root, "project");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const handler = (path: string): object => ({
  type: "command",
  command: "node",
  args: [`\${CLAUDE_PROJECT_DIR}/${path}`],
  timeout: 30,
});
const guardGroup = {
  matcher: "Write|Edit",
  hooks: [handler(GUARD)],
};
const ownerGroup = {
  matcher: "Bash",
  hooks: [handler("scripts/own-hook.mjs")],
};

describe("classifyFile: a recorded file gone from both sides", () => {
  const NONE = { kind: "none" } as const;
  const content = {
    kind: "content",
    bytes: enc("old"),
    from: "snapshot",
  } as const;

  it.each(["declined", "kept", "removed"] as const)(
    "is current, not skip, for status %s with a base",
    (status) => {
      const entry = classifyFile({
        path: "x.ts",
        source: "core",
        skipped: false,
        base: content,
        ours: undefined,
        theirs: undefined,
        jsonMerge: false,
        status,
      });
      expect(entry.action).toBe("current");
      expect(entry.reason).toContain("gone from both the project and upstream");
    },
  );

  it.each(["declined", "kept", "removed"] as const)(
    "is current for status %s with no base",
    (status) => {
      expect(
        classifyFile({
          path: "x.ts",
          source: "core",
          skipped: false,
          base: NONE,
          ours: undefined,
          theirs: undefined,
          jsonMerge: false,
          status,
        }).action,
      ).toBe("current");
    },
  );

  it("still skips a kept file upstream still ships and the project lacks, when theirs equals base", () => {
    // The other arm of rule 2: theirs is present, so the file is not gone upstream.
    expect(
      classifyFile({
        path: "x.ts",
        source: "core",
        skipped: false,
        base: content,
        ours: undefined,
        theirs: enc("old"),
        jsonMerge: false,
        status: "kept",
      }).action,
    ).toBe("skip");
  });

  it("is still skip when the lock lists the path as skipped, though both sides are gone", () => {
    expect(
      classifyFile({
        path: "x.ts",
        source: "core",
        skipped: true,
        base: content,
        ours: undefined,
        theirs: undefined,
        jsonMerge: false,
        status: "declined",
      }).action,
    ).toBe("skip");
  });
});

describe("classifyProject: settings.json with removed guard hooks", () => {
  /** A project whose settings registered a guard, edited or not by the owner. */
  function classifySettings(options: {
    ours: "base" | "owner";
    removedHooks?: ReadonlySet<string>;
  }): {
    entry: ReturnType<typeof classifyProject>["entries"][number];
    base: string;
    ours: string;
  } {
    bootstrapFresh(project);
    const theirs = buildTheirsTree({ tokens: TOKENS, packNames: [] });
    try {
      const upstream = JSON.parse(readText(theirs.dir, SETTINGS)) as {
        hooks: Record<string, unknown>;
      };
      const withHooks = (pre: unknown[]): string =>
        json({ ...upstream, hooks: { ...upstream.hooks, PreToolUse: pre } });
      const base = withHooks([guardGroup]);
      const ours =
        options.ours === "base" ? base : withHooks([guardGroup, ownerGroup]);
      simulateOlder(project, SETTINGS, base, ours);
      const input: ClassifyProjectInput = {
        targetDir: project,
        lock: readLockOrThrow(project),
        history: EMPTY_HISTORY,
        baseVersion: "1.0.0",
        ledgerPacks: [],
        tokens: TOKENS,
        theirsDir: theirs.dir,
        theirsSources: theirs.sources,
        migrations: [],
        runningVersion: "99.0.0",
        origin: "fresh",
        ...(options.removedHooks === undefined
          ? {}
          : { removedHooks: options.removedHooks }),
      };
      const entry = classifyProject(input).entries.find(
        (file) => file.path === SETTINGS,
      );
      if (entry === undefined) throw new Error("no settings entry");
      return { entry, base, ours };
    } finally {
      theirs.cleanup();
    }
  }

  it("merges, with no conflict, when both sides changed and the removed guard is the only difference in hooks", () => {
    const { entry, base, ours } = classifySettings({
      ours: "owner",
      removedHooks: new Set([GUARD]),
    });
    expect(entry).toMatchObject({ action: "merge", default: "apply" });
    expect(
      (entry.keyDiffs ?? []).filter((diff) => diff.resolution === "conflict"),
    ).toEqual([]);
    // The recorded hashes are those of the real files, not of the stripped text.
    expect(entry.oursSha256).toBe(sha256(ours));
    expect(entry.baseSha256).toBe(sha256(base));
  });

  it("does not merge the same project when no guard is removed", () => {
    const { entry } = classifySettings({ ours: "owner" });
    expect(entry.action).not.toBe("merge");
  });

  it("takes theirs when ours is the base", () => {
    const { entry, base } = classifySettings({
      ours: "base",
      removedHooks: new Set([GUARD]),
    });
    expect(entry).toMatchObject({ action: "take", default: "apply" });
    expect(entry.oursSha256).toBe(sha256(base));
  });
});

describe("classifyProject: a migration rename the upstream tree does not have", () => {
  const MOVE = [
    {
      id: "move-lefthook",
      since: "1.5.0",
      renames: [{ from: "lefthook.yml", to: "cfg/lefthook.yml" }],
    },
  ];

  function classify(moveUpstream: boolean): ReturnType<typeof classifyProject> {
    bootstrapFresh(project);
    const theirs = buildTheirsTree({ tokens: TOKENS, packNames: [] });
    try {
      if (moveUpstream) {
        const content = readText(theirs.dir, "lefthook.yml");
        rmSync(join(theirs.dir, "lefthook.yml"));
        mkdirSync(join(theirs.dir, "cfg"));
        writeFileSync(join(theirs.dir, "cfg", "lefthook.yml"), content);
      }
      return classifyProject({
        targetDir: project,
        lock: readLockOrThrow(project),
        history: EMPTY_HISTORY,
        baseVersion: "1.0.0",
        ledgerPacks: [],
        tokens: TOKENS,
        theirsDir: theirs.dir,
        theirsSources: theirs.sources,
        migrations: MOVE,
        runningVersion: "1.5.0",
        origin: "fresh",
      });
    } finally {
      theirs.cleanup();
    }
  }

  it("renames when the target is in the theirs tree", () => {
    const result = classify(true);
    expect(
      result.entries.find((entry) => entry.path === "lefthook.yml"),
    ).toMatchObject({ action: "rename", renamedTo: "cfg/lefthook.yml" });
  });

  it("ignores the rename when the target is absent from theirs: the file is classified as an ordinary one", () => {
    const result = classify(false);
    const entry = result.entries.find((file) => file.path === "lefthook.yml");
    expect(entry?.action).toBe("current");
    expect(Object.hasOwn(entry ?? {}, "renamedTo")).toBe(false);
    expect(result.summary.rename).toBe(0);
    expect(
      result.entries.some((file) => file.path === "cfg/lefthook.yml"),
    ).toBe(false);
  });
});
