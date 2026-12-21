// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The 2.0.0 notices the 1.x CLI prints: which apply for a set of facts
 * (`v2Notices`), how the block is formatted (`formatV2Notices`) and which
 * lock entries count as hook copies (`lockOwnedHookCopies`).
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { buildLock } from "../src/lock.js";
import type { Lock, LockFile } from "../src/lock.js";
import {
  DECISION_GATE_HOOK_PATH,
  formatV2Notices,
  lockOwnedHookCopies,
  v2Notices,
} from "../src/v2-notices.js";
import type { V2Notice, V2NoticeFacts, V2NoticeId } from "../src/v2-notices.js";

const CUSTOMIZE_TEXT =
  "/customize becomes /groundwork:customize: 2.0.0 ships it in the groundwork Claude Code plugin.";
const HOOK_TEXT =
  "2.0.0 stops installing copies of the guard hooks: the groundwork plugin runs them.";
const DECISION_GATE_TEXT =
  "2.0.0 replaces the inject-decision-gate hook with guard-readonly-bash in the baseline and moves the decision gate to the harness-extras pack: add that pack to keep it.";
const NODE_TEXT =
  "Node 22 stays supported until 30 April 2027, its end of life. Move to Node 24 or later before then.";

const QUIET: V2NoticeFacts = {
  customize: false,
  installsHookCopies: false,
  lockOwnedHookCopies: 0,
  decisionGate: false,
  nodeVersion: "24.1.0",
};

function ids(facts: Partial<V2NoticeFacts>): V2NoticeId[] {
  return v2Notices({ ...QUIET, ...facts }).map((notice) => notice.id);
}

function lockWith(files: LockFile[]): Lock {
  return buildLock({
    baseVersion: "1.9.2",
    origin: "fresh",
    tokens: {},
    via: "fresh",
    updatedAt: "2026-12-18T00:00:00.000Z",
    skip: [],
    files,
  });
}

function entry(
  path: string,
  source = "core",
  status: LockFile["status"] = "installed",
): LockFile {
  return { path, source, baseSha256: null, status };
}

describe("v2Notices", () => {
  it("returns nothing when no fact applies", () => {
    expect(v2Notices(QUIET)).toEqual([]);
  });

  it("returns the customize rename with its exact text", () => {
    expect(v2Notices({ ...QUIET, customize: true })).toEqual([
      { id: "customize-rename", text: CUSTOMIZE_TEXT },
    ]);
  });

  it("returns the hook notice without a count when the run installs copies", () => {
    expect(v2Notices({ ...QUIET, installsHookCopies: true })).toEqual([
      { id: "hook-copies", text: HOOK_TEXT },
    ]);
  });

  it("returns the hook notice with the singular count for one recorded copy", () => {
    expect(v2Notices({ ...QUIET, lockOwnedHookCopies: 1 })).toEqual([
      {
        id: "hook-copies",
        text: `${HOOK_TEXT} Upgrading removes only the 1 hook file recorded in .groundwork/groundwork.lock.json; any other file under .claude/hooks/ stays.`,
      },
    ]);
  });

  it("returns the plural count for several recorded copies", () => {
    expect(
      v2Notices({ ...QUIET, installsHookCopies: true, lockOwnedHookCopies: 7 }),
    ).toEqual([
      {
        id: "hook-copies",
        text: `${HOOK_TEXT} Upgrading removes only the 7 hook files recorded in .groundwork/groundwork.lock.json; any other file under .claude/hooks/ stays.`,
      },
    ]);
  });

  it("exports the decision gate hook path", () => {
    expect(DECISION_GATE_HOOK_PATH).toBe(
      ".claude/hooks/inject-decision-gate.mjs",
    );
  });

  it("returns the decision gate notice with its exact text", () => {
    expect(v2Notices({ ...QUIET, decisionGate: true })).toEqual([
      { id: "decision-gate", text: DECISION_GATE_TEXT },
    ]);
  });

  it("does not switch the decision gate notice on from the hook facts alone", () => {
    expect(ids({ installsHookCopies: true, lockOwnedHookCopies: 4 })).toEqual([
      "hook-copies",
    ]);
  });

  it("returns the node notice with its exact text on Node 22", () => {
    expect(v2Notices({ ...QUIET, nodeVersion: "22.13.0" })).toEqual([
      { id: "node-22", text: NODE_TEXT },
    ]);
  });

  it.each(["22.13.0", "v22.13.0", "22.0.0", "v22.99.1"])(
    "treats %s as Node 22",
    (nodeVersion) => {
      expect(ids({ nodeVersion })).toEqual(["node-22"]);
    },
  );

  it.each(["20.11.1", "v20.0.0", "24.0.0", "26.1.0", "v26.0.0", "220.1.0"])(
    "stays quiet about Node for %s",
    (nodeVersion) => {
      expect(ids({ nodeVersion })).toEqual([]);
    },
  );

  it.each(["", "garbage", "v", "x.22.0", ".22"])(
    "stays quiet about Node for the unparseable version %j",
    (nodeVersion) => {
      expect(ids({ nodeVersion })).toEqual([]);
    },
  );

  it("returns every notice in the order customize, hooks, decision gate, node", () => {
    const notices = v2Notices({
      customize: true,
      installsHookCopies: true,
      lockOwnedHookCopies: 2,
      decisionGate: true,
      nodeVersion: "22.13.0",
    });
    expect(notices.map((notice) => notice.id)).toEqual([
      "customize-rename",
      "hook-copies",
      "decision-gate",
      "node-22",
    ]);
  });

  it("does not let one notice switch another on", () => {
    expect(ids({ customize: true, nodeVersion: "24.0.0" })).toEqual([
      "customize-rename",
    ]);
    expect(ids({ lockOwnedHookCopies: 3 })).toEqual(["hook-copies"]);
    expect(ids({ decisionGate: true })).toEqual(["decision-gate"]);
  });

  it("types its notices", () => {
    expectTypeOf(v2Notices).returns.toEqualTypeOf<V2Notice[]>();
    expectTypeOf<V2Notice["id"]>().toEqualTypeOf<V2NoticeId>();
  });
});

describe("formatV2Notices", () => {
  it("returns undefined for an empty list", () => {
    expect(formatV2Notices([])).toBeUndefined();
  });

  it("prints the heading and one bullet line per notice", () => {
    const block = formatV2Notices(
      v2Notices({
        customize: true,
        installsHookCopies: true,
        lockOwnedHookCopies: 0,
        decisionGate: true,
        nodeVersion: "22.1.0",
      }),
    );
    expect(block).toBe(
      [
        "Coming in 2.0.0:",
        `  - ${CUSTOMIZE_TEXT}`,
        `  - ${HOOK_TEXT}`,
        `  - ${DECISION_GATE_TEXT}`,
        `  - ${NODE_TEXT}`,
      ].join("\n"),
    );
  });

  it("prints a single notice without a trailing newline", () => {
    expect(formatV2Notices([{ id: "node-22", text: NODE_TEXT }])).toBe(
      `Coming in 2.0.0:\n  - ${NODE_TEXT}`,
    );
  });
});

describe("lockOwnedHookCopies", () => {
  it("returns an empty list for a lock with no files", () => {
    expect(lockOwnedHookCopies(lockWith([]))).toEqual([]);
  });

  it("returns the installed core hook paths, sorted", () => {
    const lock = lockWith([
      entry(".claude/hooks/zeta.mjs"),
      entry(".claude/hooks/alpha.mjs"),
      entry("eslint.config.js"),
    ]);
    expect(lockOwnedHookCopies(lock)).toEqual([
      ".claude/hooks/alpha.mjs",
      ".claude/hooks/zeta.mjs",
    ]);
  });

  it("counts a nested file under .claude/hooks/", () => {
    expect(
      lockOwnedHookCopies(lockWith([entry(".claude/hooks/lib/x.mjs")])),
    ).toEqual([".claude/hooks/lib/x.mjs"]);
  });

  it("does not count a sibling directory that only shares the prefix text", () => {
    expect(
      lockOwnedHookCopies(lockWith([entry(".claude/hooksx/a.mjs")])),
    ).toEqual([]);
  });

  it.each([
    ["a pack file", "pack:quality", "installed"],
    ["a skill file", "skill", "installed"],
    ["a kept file", "core", "kept"],
    ["a declined file", "core", "declined"],
    ["a removed file", "core", "removed"],
  ] as const)("does not count %s", (_name, source, status) => {
    expect(
      lockOwnedHookCopies(
        lockWith([entry(".claude/hooks/a.mjs", source, status)]),
      ),
    ).toEqual([]);
  });

  it("counts only the qualifying entries of a mixed lock", () => {
    const lock = lockWith([
      entry(".claude/hooks/a.mjs"),
      entry(".claude/hooks/b.mjs", "pack:quality"),
      entry(".claude/hooks/c.mjs", "core", "kept"),
      entry(".claude/hooks/d.mjs"),
    ]);
    expect(lockOwnedHookCopies(lock)).toEqual([
      ".claude/hooks/a.mjs",
      ".claude/hooks/d.mjs",
    ]);
  });
});
