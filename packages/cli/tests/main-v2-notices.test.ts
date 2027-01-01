// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `main()` prints the "Coming in 2.0.0:" block on stderr (`console.warn`)
 * when fresh, adopt, `--add-pack`, `--check-update` and `--update` finish
 * without throwing, and never for `--help`, `--version`, `--list-packs`,
 * `--register-pack`, `--record-update` or a failing run. Fresh and adopt run
 * for real against a temp directory (git and the skill installer are mocked);
 * the update modes are mocked, so what matters there is the lock the notices
 * read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type * as PluginModule from "../src/plugin.js";
import type * as LockModule from "../src/lock.js";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CUSTOMIZE_SKILL_FILE_NAMES } from "../src/customize-paths.js";
import {
  buildLock,
  LOCK_FILE,
  parseLock,
  readLock,
  serializeLock,
} from "../src/lock.js";
import { runCheckUpdate } from "../src/check-update.js";
import { runRecordUpdate } from "../src/record-update.js";
import { runRegisterPack } from "../src/register-pack.js";
import { runUpdate } from "../src/update.js";
import { DECISION_GATE_HOOK_PATH } from "../src/v2-notices.js";

vi.mock("../src/git.js", () => ({ gitInit: vi.fn(), runInstall: vi.fn() }));
vi.mock("../src/plugin.js", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginModule>()),
  // Behaves like the real installer: the fresh lock records the skill files.
  installCustomizeSkill: vi.fn((dir: string) => {
    for (const name of CUSTOMIZE_SKILL_FILE_NAMES) {
      const abs = join(dir, ".claude", "skills", "customize", name);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, `payload ${name}\n`);
    }
    return {
      filesWritten: CUSTOMIZE_SKILL_FILE_NAMES.map((name) =>
        join(".claude", "skills", "customize", name),
      ),
    };
  }),
  installCustomizeSkillGuarded: vi.fn(() => ({
    filesWritten: [],
    location: "claude" as const,
  })),
}));
vi.mock("../src/lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof LockModule>();
  return { ...actual, readLock: vi.fn(actual.readLock) };
});
vi.mock("../src/check-update.js", () => ({ runCheckUpdate: vi.fn() }));
vi.mock("../src/update.js", () => ({ runUpdate: vi.fn() }));
vi.mock("../src/record-update.js", () => ({ runRecordUpdate: vi.fn() }));
vi.mock("../src/register-pack.js", () => ({ runRegisterPack: vi.fn() }));

const { main } = await import("../src/main.js");

const HEADING = "Coming in 2.0.0:";
const CUSTOMIZE_TEXT =
  "/customize becomes /groundwork:customize: 2.0.0 ships it in the groundwork Claude Code plugin.";
const HOOK_TEXT =
  "2.0.0 stops installing copies of the guard hooks: the groundwork plugin runs them.";
const DECISION_GATE_TEXT =
  "2.0.0 replaces the inject-decision-gate hook with guard-readonly-bash in the baseline and moves the decision gate to the harness-extras pack: add that pack to keep it.";
const NODE_TEXT =
  "Node 22 stays supported until 30 April 2027, its end of life. Move to Node 24 or later before then.";

const nodeDescriptor = Object.getOwnPropertyDescriptor(
  process.versions,
  "node",
);

function stubNode(version: string): void {
  Object.defineProperty(process.versions, "node", {
    value: version,
    configurable: true,
    enumerable: true,
    writable: true,
  });
}

describe("main: 2.0.0 notices", () => {
  let root: string;
  let warn: MockInstance<typeof console.warn>;
  let log: MockInstance<typeof console.log>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "main-v2-notices-"));
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    stubNode("24.1.0");
  });

  afterEach(() => {
    if (nodeDescriptor) {
      Object.defineProperty(process.versions, "node", nodeDescriptor);
    }
    vi.restoreAllMocks();
    vi.mocked(readLock).mockReset();
    vi.mocked(runCheckUpdate).mockReset();
    vi.mocked(runUpdate).mockReset();
    vi.mocked(runRecordUpdate).mockReset();
    vi.mocked(runRegisterPack).mockReset();
    rmSync(root, { recursive: true, force: true });
  });

  /** The warn call that holds the block, or "" when there is none. */
  function block(): string {
    return (
      warn.mock.calls
        .map((call) => String(call[0]))
        .find((text) => text.includes(HEADING)) ?? ""
    );
  }

  /** The call order of the warn call holding the block, or -1 when none. */
  function blockOrder(): number {
    const index = warn.mock.calls.findIndex((call) =>
      String(call[0]).includes(HEADING),
    );
    return index < 0 ? -1 : (warn.mock.invocationCallOrder[index] ?? -1);
  }

  function blocks(): string[] {
    return warn.mock.calls
      .map((call) => String(call[0]))
      .filter((text) => text.includes(HEADING));
  }

  /** A fresh project built by main() itself, so its lock is the real one. */
  function freshProject(name = "fresh"): string {
    const dir = join(root, name);
    main([dir, "--skip-install", "--name", "acme"]);
    warn.mockClear();
    log.mockClear();
    return dir;
  }

  function hookEntryCount(dir: string): number {
    const lock = parseLock(readFileSync(join(dir, LOCK_FILE), "utf8"));
    return lock.files.filter(
      (file) =>
        file.path.startsWith(".claude/hooks/") &&
        file.source === "core" &&
        file.status === "installed",
    ).length;
  }

  /** Rewrites the project's lock without the entries `drop` selects. */
  function rewriteLock(dir: string, drop: (path: string) => boolean): void {
    const lock = parseLock(readFileSync(join(dir, LOCK_FILE), "utf8"));
    writeFileSync(
      join(dir, LOCK_FILE),
      serializeLock(
        buildLock({
          baseVersion: lock.baseVersion,
          origin: lock.origin,
          tokens: lock.tokens,
          via: lock.via,
          updatedAt: lock.updatedAt,
          skip: lock.skip,
          files: lock.files.filter((file) => !drop(file.path)),
        }),
      ),
    );
  }

  /** Rewrites the lock so the gate hook is recorded under `source`, or not at all. */
  function setDecisionGateInLock(
    dir: string,
    record: { source: string; status: "installed" | "kept" } | undefined,
  ): void {
    const lock = parseLock(readFileSync(join(dir, LOCK_FILE), "utf8"));
    const files = lock.files.filter(
      (file) => file.path !== DECISION_GATE_HOOK_PATH,
    );
    if (record) {
      files.push({
        path: DECISION_GATE_HOOK_PATH,
        source: record.source,
        baseSha256: "0".repeat(64),
        status: record.status,
      });
    }
    writeFileSync(
      join(dir, LOCK_FILE),
      serializeLock(
        buildLock({
          baseVersion: lock.baseVersion,
          origin: lock.origin,
          tokens: lock.tokens,
          via: lock.via,
          updatedAt: lock.updatedAt,
          skip: lock.skip,
          files,
        }),
      ),
    );
  }

  /** A fresh project whose lock records the gate hook as an installed core file. */
  function projectWithCoreGate(): string {
    const dir = freshProject();
    setDecisionGateInLock(dir, { source: "core", status: "installed" });
    return dir;
  }

  /** Rewrites the project's lock without any `.claude/hooks/` entry. */
  function dropHooksFromLock(dir: string): void {
    rewriteLock(dir, (path) => path.startsWith(".claude/hooks/"));
  }

  /** Rewrites the lock without the decision gate entry only. */
  function dropDecisionGateFromLock(dir: string): void {
    rewriteLock(dir, (path) => path === DECISION_GATE_HOOK_PATH);
  }

  describe("fresh mode", () => {
    it("prints the block once on stderr with the customize, hook and count lines", () => {
      const dir = join(root, "fresh");
      main([dir, "--skip-install", "--name", "acme"]);
      const count = hookEntryCount(dir);
      expect(count).toBeGreaterThan(1);
      expect(blocks()).toHaveLength(1);
      const text = block() ?? "";
      expect(text.startsWith(`${HEADING}\n`)).toBe(true);
      expect(text).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(text).toContain(`  - ${HOOK_TEXT} Upgrading removes only the`);
      expect(text).toContain(`the ${String(count)} hook files recorded in`);
      expect(text).not.toContain(DECISION_GATE_TEXT);
      expect(text).not.toContain(NODE_TEXT);
    });

    it("prints no decision gate line for a core-only run", () => {
      main([join(root, "fresh"), "--skip-install"]);
      expect(block()).toContain(`  - ${HOOK_TEXT}`);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no decision gate line with --pack harness-extras, which writes the gate as a pack file", () => {
      const dir = join(root, "fresh");
      main([dir, "--skip-install", "--pack", "harness-extras"]);
      const lock = parseLock(readFileSync(join(dir, LOCK_FILE), "utf8"));
      const entry = lock.files.find(
        (file) => file.path === DECISION_GATE_HOOK_PATH,
      );
      // Precondition: the lock records the gate, under the pack.
      expect(entry).toMatchObject({ source: "pack:harness-extras" });
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints it after the ready line", () => {
      main([join(root, "fresh"), "--skip-install"]);
      expect(blockOrder()).toBeGreaterThan(
        Math.max(...log.mock.invocationCallOrder),
      );
    });

    it("keeps the block out of stdout", () => {
      main([join(root, "fresh"), "--skip-install"]);
      expect(log.mock.calls.some((c) => String(c[0]).includes(HEADING))).toBe(
        false,
      );
    });

    it("adds the Node line on Node 22", () => {
      stubNode("22.13.0");
      main([join(root, "fresh"), "--skip-install"]);
      expect(block()).toContain(`  - ${NODE_TEXT}`);
    });

    it("omits the Node line on Node 24", () => {
      main([join(root, "fresh"), "--skip-install"]);
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).not.toContain("Node 22");
    });
  });

  describe("adopt mode", () => {
    function adoptable(): string {
      const dir = join(root, "adopted");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{"name":"legacy","version":"1.0.0"}\n',
      );
      return dir;
    }

    it("prints the customize and hook lines, with no count, when no lock exists", () => {
      main([adoptable(), "--adopt"]);
      expect(blocks()).toHaveLength(1);
      const text = block() ?? "";
      expect(text).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(text).toContain(`  - ${HOOK_TEXT}`);
      expect(text).not.toContain("Upgrading removes");
    });

    it("prints no decision gate line, because the baseline no longer stages the gate hook", () => {
      main([adoptable(), "--adopt"]);
      expect(block()).toContain(`  - ${HOOK_TEXT}`);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints it after the next-step line, on stderr only", () => {
      main([adoptable(), "--adopt"]);
      expect(blockOrder()).toBeGreaterThan(
        Math.max(...log.mock.invocationCallOrder),
      );
      expect(log.mock.calls.some((c) => String(c[0]).includes(HEADING))).toBe(
        false,
      );
    });

    it("names the lock's hook copies when the adopted project has a lock", () => {
      const dir = freshProject();
      const count = hookEntryCount(dir);
      main([dir, "--adopt"]);
      expect(block()).toContain(`the ${String(count)} hook files recorded in`);
    });
  });

  describe("--add-pack", () => {
    it("prints the customize line and the lock's hook count, without claiming an install", () => {
      const dir = freshProject();
      const count = hookEntryCount(dir);
      main([dir, "--add-pack", "licensing"]);
      expect(blocks()).toHaveLength(1);
      const text = block() ?? "";
      expect(text).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(text).toContain(`the ${String(count)} hook files recorded in`);
      expect(text).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints the decision gate line, after the hook line, when the lock records the gate as an installed core file", () => {
      const dir = projectWithCoreGate();
      main([dir, "--add-pack", "licensing"]);
      const text = block();
      expect(text).toContain(`  - ${DECISION_GATE_TEXT}`);
      expect(text.indexOf(DECISION_GATE_TEXT)).toBeGreaterThan(
        text.indexOf(HOOK_TEXT),
      );
    });

    it("prints no decision gate line when the lock records the gate under a pack", () => {
      const dir = freshProject();
      setDecisionGateInLock(dir, {
        source: "pack:harness-extras",
        status: "installed",
      });
      main([dir, "--add-pack", "licensing"]);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no hook line when the lock owns no hook copies", () => {
      const dir = freshProject();
      dropHooksFromLock(dir);
      main([dir, "--add-pack", "licensing"]);
      const text = block() ?? "";
      expect(text).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(text).not.toContain("guard hooks");
      expect(text).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no block when the run fails", () => {
      const dir = freshProject();
      expect(() => main([dir, "--add-pack", "no-such-pack"])).toThrow();
      expect(block()).toBe("");
    });
  });

  describe("--check-update", () => {
    it.each([0, 3])("prints the block for exit code %i", (code) => {
      const dir = projectWithCoreGate();
      vi.mocked(runCheckUpdate).mockReturnValue(code);
      expect(main([dir, "--check-update"])).toBe(code);
      expect(blocks()).toHaveLength(1);
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).toContain("hook files recorded in");
      expect(block()).toContain(`  - ${DECISION_GATE_TEXT}`);
    });

    it.each([0, 3])(
      "with --json keeps stdout one JSON document and the block on stderr (exit %i)",
      (code) => {
        const dir = freshProject();
        vi.mocked(runCheckUpdate).mockImplementation(() => {
          console.log(JSON.stringify({ schemaVersion: 1, status: "ok" }));
          return code;
        });
        main([dir, "--check-update", "--json"]);
        expect(log.mock.calls).toHaveLength(1);
        expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
          schemaVersion: 1,
          status: "ok",
        });
        expect(blocks()).toHaveLength(1);
      },
    );

    it("prints no hook line when the lock owns none", () => {
      const dir = freshProject();
      dropHooksFromLock(dir);
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).not.toContain("guard hooks");
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints the hook line but no decision gate line when only the gate entry is gone", () => {
      const dir = projectWithCoreGate();
      dropDecisionGateFromLock(dir);
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(block()).toContain(`  - ${HOOK_TEXT}`);
      expect(block()).toContain("hook files recorded in");
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no decision gate line when the lock records the gate under a pack", () => {
      const dir = freshProject();
      setDecisionGateInLock(dir, {
        source: "pack:harness-extras",
        status: "installed",
      });
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(block()).toContain(`  - ${HOOK_TEXT}`);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no decision gate line when the lock records the gate as a kept core file", () => {
      const dir = freshProject();
      setDecisionGateInLock(dir, { source: "core", status: "kept" });
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints only the customize line for a project with no lock", () => {
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([join(root, "empty"), "--check-update"]);
      expect(block()).toBe(`${HEADING}\n  - ${CUSTOMIZE_TEXT}`);
    });

    it("adds the Node line on Node 22", () => {
      stubNode("22.13.0");
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([join(root, "empty"), "--check-update"]);
      expect(block()).toBe(
        `${HEADING}\n  - ${CUSTOMIZE_TEXT}\n  - ${NODE_TEXT}`,
      );
    });

    it("prints no block when the check throws", () => {
      vi.mocked(runCheckUpdate).mockImplementation(() => {
        throw new Error("history unreadable");
      });
      expect(() => main([join(root, "empty"), "--check-update"])).toThrow();
      expect(block()).toBe("");
    });
  });

  describe("--update", () => {
    it("prints the customize, hook and decision gate lines when the lock records the gate as an installed core file", () => {
      const dir = projectWithCoreGate();
      vi.mocked(runUpdate).mockReturnValue(0);
      main([dir, "--update"]);
      expect(blocks()).toHaveLength(1);
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).toContain("hook files recorded in");
      expect(block()).toContain(`  - ${DECISION_GATE_TEXT}`);
    });

    it("prints the customize and hook lines but no decision gate line for a fresh lock", () => {
      const dir = freshProject();
      vi.mocked(runUpdate).mockReturnValue(0);
      main([dir, "--update"]);
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).toContain("hook files recorded in");
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no hook line when the lock owns none", () => {
      const dir = freshProject();
      dropHooksFromLock(dir);
      vi.mocked(runUpdate).mockReturnValue(0);
      main([dir, "--update"]);
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).not.toContain("guard hooks");
    });

    it("prints no block when the update throws", () => {
      vi.mocked(runUpdate).mockImplementation(() => {
        throw new Error("refused");
      });
      expect(() => main([join(root, "empty"), "--update"])).toThrow();
      expect(block()).toBe("");
    });
  });

  describe("an unreadable lock", () => {
    const WARNING =
      "warning: could not read .groundwork/groundwork.lock.json for the 2.0.0 notices";

    function warningLines(): string[] {
      return warn.mock.calls
        .map((call) => String(call[0]))
        .filter((text) => text.startsWith(WARNING));
    }

    it("keeps --check-update's code and stdout, warns once and counts 0 copies", () => {
      const dir = freshProject();
      vi.mocked(readLock).mockImplementation(() => {
        throw new Error("boom");
      });
      vi.mocked(runCheckUpdate).mockImplementation(() => {
        console.log(JSON.stringify({ schemaVersion: 1 }));
        return 3;
      });
      expect(main([dir, "--check-update", "--json"])).toBe(3);
      expect(log.mock.calls).toEqual([[JSON.stringify({ schemaVersion: 1 })]]);
      const lines = warningLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("boom");
      expect(blocks()).toHaveLength(1);
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).not.toContain("Upgrading removes");
    });

    it("keeps --update's result, warns once and counts 0 copies", () => {
      const dir = freshProject();
      vi.mocked(readLock).mockImplementation(() => {
        throw new Error("boom");
      });
      vi.mocked(runUpdate).mockReturnValue(0);
      expect(main([dir, "--update"])).toBe(0);
      const lines = warningLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("boom");
      expect(block()).toContain(`  - ${CUSTOMIZE_TEXT}`);
      expect(block()).not.toContain("Upgrading removes");
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });
  });

  describe("modes that never print it", () => {
    it.each([
      ["--help", ["--help"]],
      ["--version", ["--version"]],
      ["--list-packs", ["--list-packs"]],
      ["--list-packs --json", ["--list-packs", "--json"]],
    ])("prints no block for %s", (_name, argv) => {
      stubNode("22.13.0");
      main(argv);
      expect(block()).toBe("");
      expect(log.mock.calls.some((c) => String(c[0]).includes(HEADING))).toBe(
        false,
      );
    });

    it("prints no block for --list-packs <dir>, text or --json", () => {
      stubNode("22.13.0");
      const dir = freshProject();
      main([dir, "--list-packs"]);
      main([dir, "--list-packs", "--json"]);
      expect(block()).toBe("");
    });

    it("prints no block for --register-pack", () => {
      stubNode("22.13.0");
      main([freshProject(), "--register-pack", "licensing"]);
      expect(runRegisterPack).toHaveBeenCalledTimes(1);
      expect(block()).toBe("");
    });

    it("prints no block for --record-update", () => {
      stubNode("22.13.0");
      vi.mocked(runRecordUpdate).mockReturnValue(0);
      main([freshProject(), "--record-update"]);
      expect(runRecordUpdate).toHaveBeenCalledTimes(1);
      expect(block()).toBe("");
    });

    it("prints no block for a fresh run that fails", () => {
      stubNode("22.13.0");
      expect(() =>
        main([join(root, "fresh"), "--pack", "no-such-pack"]),
      ).toThrow();
      expect(block()).toBe("");
    });
  });
});
