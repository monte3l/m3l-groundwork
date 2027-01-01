// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `main()` prints the "Upgrade notes:" block on stderr (`console.warn`) when
 * fresh, adopt, `--add-pack`, `--check-update` and `--update` finish without
 * throwing, and never for `--help`, `--version`, `--list-packs`,
 * `--register-pack`, `--record-update` or a failing run. Fresh and adopt run
 * for real against a temp directory (git is mocked) and print only the Node
 * note, since a fresh bootstrap copies no guard hook and no skill; the update
 * modes are mocked, so what matters there is the lock the notes read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type * as LockModule from "../src/lock.js";
import type * as UpdateModule from "../src/update.js";
import type * as CheckUpdateModule from "../src/check-update.js";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildLock,
  LOCK_FILE,
  parseLock,
  readLock,
  serializeLock,
} from "../src/lock.js";
import type { LockFile } from "../src/lock.js";
import { runCheckUpdate } from "../src/check-update.js";
import { runRecordUpdate } from "../src/record-update.js";
import { runRegisterPack } from "../src/register-pack.js";
import { runUpdate } from "../src/update.js";

vi.mock("../src/git.js", () => ({ gitInit: vi.fn(), runInstall: vi.fn() }));
vi.mock("../src/lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof LockModule>();
  return { ...actual, readLock: vi.fn(actual.readLock) };
});
vi.mock("../src/check-update.js", () => ({ runCheckUpdate: vi.fn() }));
vi.mock("../src/update.js", () => ({ runUpdate: vi.fn() }));
vi.mock("../src/record-update.js", () => ({ runRecordUpdate: vi.fn() }));
vi.mock("../src/register-pack.js", () => ({ runRegisterPack: vi.fn() }));

const { main } = await import("../src/main.js");

const HEADING = "Upgrade notes:";
const PLUGIN_PREFIX =
  "the groundwork Claude Code plugin now runs the guard hooks and ships /customize as /groundwork:customize.";
const DECISION_GATE_TEXT =
  "the inject-decision-gate hook moved from the baseline to the harness-extras pack: an update removes an unedited copy, so run --add-pack harness-extras to keep it.";
const NODE_TEXT =
  "Node 22 stays supported until 30 April 2027, its end of life. Move to Node 24 or later before then.";
const GATE_PATH = ".claude/hooks/inject-decision-gate.mjs";
const SKILL_PATH = ".claude/skills/customize/SKILL.md";

const GUARDS = [
  "guard-branch-isolation",
  "guard-double-background",
  "guard-git-push-signed",
  "guard-hub-src-writes",
  "guard-js-extension",
  "guard-no-commonjs",
  "guard-protected-paths",
  "guard-readonly-bash",
  "guard-secret-writes",
].map((name) => `.claude/hooks/${name}.mjs`);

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

function entry(
  path: string,
  source = "core",
  status: LockFile["status"] = "installed",
): LockFile {
  return { path, source, baseSha256: "0".repeat(64), status };
}

describe("main: upgrade notes", () => {
  let root: string;
  let warn: MockInstance<typeof console.warn>;
  let log: MockInstance<typeof console.log>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "main-upgrade-notes-"));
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

  function blocks(): string[] {
    return warn.mock.calls
      .map((call) => String(call[0]))
      .filter((text) => text.includes(HEADING));
  }

  function blockOrder(): number {
    const index = warn.mock.calls.findIndex((call) =>
      String(call[0]).includes(HEADING),
    );
    return index < 0 ? -1 : (warn.mock.invocationCallOrder[index] ?? -1);
  }

  /** A fresh project built by main() itself, so its lock is the real one. */
  function freshProject(name = "fresh"): string {
    const dir = join(root, name);
    main([dir, "--skip-install", "--name", "acme"]);
    warn.mockClear();
    log.mockClear();
    return dir;
  }

  /** Rewrites the project's lock with `extra` entries added (replacing same-path ones). */
  function addToLock(dir: string, extra: LockFile[]): void {
    const lock = parseLock(readFileSync(join(dir, LOCK_FILE), "utf8"));
    const paths = new Set(extra.map((file) => file.path));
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
          files: [
            ...lock.files.filter((file) => !paths.has(file.path)),
            ...extra,
          ],
        }),
      ),
    );
  }

  /** A fresh-origin project whose lock records what a 1.x CLI installed. */
  function oldProject(extra: LockFile[] = []): string {
    const dir = freshProject();
    addToLock(dir, [
      ...GUARDS.map((path) => entry(path)),
      entry(SKILL_PATH, "skill"),
      ...extra,
    ]);
    return dir;
  }

  describe("fresh mode", () => {
    it("prints no block on Node 24: a fresh project holds no guard and no skill copy to upgrade", () => {
      main([join(root, "fresh"), "--skip-install"]);
      expect(blocks()).toEqual([]);
    });

    it("prints only the Node line on Node 22, once, on stderr, after the ready line", () => {
      stubNode("22.13.0");
      main([join(root, "fresh"), "--skip-install"]);
      expect(blocks()).toHaveLength(1);
      expect(block()).toBe(`${HEADING}\n  - ${NODE_TEXT}`);
      expect(blockOrder()).toBeGreaterThan(
        Math.max(...log.mock.invocationCallOrder),
      );
      expect(log.mock.calls.some((c) => String(c[0]).includes(HEADING))).toBe(
        false,
      );
    });

    it("prints no plugin or decision gate note even with --pack harness-extras", () => {
      stubNode("22.13.0");
      main([join(root, "fresh"), "--skip-install", "--pack", "harness-extras"]);
      expect(block()).toBe(`${HEADING}\n  - ${NODE_TEXT}`);
    });

    it("prints no block for a fresh run that fails", () => {
      stubNode("22.13.0");
      expect(() =>
        main([join(root, "fresh"), "--pack", "no-such-pack"]),
      ).toThrow();
      expect(block()).toBe("");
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

    it("prints no block on Node 24", () => {
      main([adoptable(), "--adopt"]);
      expect(blocks()).toEqual([]);
    });

    it("prints only the Node line on Node 22, after the next step, on stderr only", () => {
      stubNode("22.13.0");
      main([adoptable(), "--adopt"]);
      expect(block()).toBe(`${HEADING}\n  - ${NODE_TEXT}`);
      expect(blockOrder()).toBeGreaterThan(
        Math.max(...log.mock.invocationCallOrder),
      );
      expect(log.mock.calls.some((c) => String(c[0]).includes(HEADING))).toBe(
        false,
      );
    });
  });

  describe("--add-pack", () => {
    it("prints the plugin note, counting the lock's guard copies and the skill copy", () => {
      const dir = oldProject();
      main([dir, "--add-pack", "licensing"]);
      expect(blocks()).toHaveLength(1);
      expect(block()).toContain(
        `  - ${PLUGIN_PREFIX} This project keeps its 9 guard hook copies and its /customize copy until you install the plugin`,
      );
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints the decision gate note, after the plugin note, when the lock records the gate as an installed core file", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      main([dir, "--add-pack", "licensing"]);
      const text = block();
      expect(text).toContain(`  - ${DECISION_GATE_TEXT}`);
      expect(text.indexOf(DECISION_GATE_TEXT)).toBeGreaterThan(
        text.indexOf(PLUGIN_PREFIX),
      );
    });

    it("prints no decision gate note when the lock records the gate under a pack", () => {
      const dir = oldProject([entry(GATE_PATH, "pack:harness-extras")]);
      main([dir, "--add-pack", "licensing"]);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no block for a lock that records no guard and no skill", () => {
      const dir = freshProject();
      main([dir, "--add-pack", "licensing"]);
      expect(blocks()).toEqual([]);
    });

    it("prints no block when the run fails", () => {
      const dir = oldProject();
      expect(() => main([dir, "--add-pack", "no-such-pack"])).toThrow();
      expect(block()).toBe("");
    });
  });

  describe("--check-update", () => {
    it.each([0, 3])("prints the plugin note for exit code %i", (code) => {
      const dir = oldProject([entry(GATE_PATH)]);
      vi.mocked(runCheckUpdate).mockReturnValue(code);
      expect(main([dir, "--check-update"])).toBe(code);
      expect(blocks()).toHaveLength(1);
      expect(block()).toContain(`  - ${PLUGIN_PREFIX}`);
      expect(block()).toContain(`  - ${DECISION_GATE_TEXT}`);
    });

    it.each([0, 3])(
      "with --json keeps stdout one JSON document and the block on stderr (exit %i)",
      (code) => {
        const dir = oldProject();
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

    it("counts one guard copy and no skill as 'its guard hook copy'", () => {
      const dir = freshProject();
      addToLock(dir, [entry(GUARDS[0] ?? "")]);
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(block()).toContain("This project keeps its guard hook copy until");
    });

    it("counts only the skill when no guard is recorded", () => {
      const dir = freshProject();
      addToLock(dir, [entry(SKILL_PATH, "skill")]);
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(block()).toContain("This project keeps its /customize copy until");
    });

    it("ignores a guard the lock records as kept or under a pack", () => {
      const dir = freshProject();
      addToLock(dir, [
        entry(GUARDS[0] ?? "", "core", "kept"),
        entry(GUARDS[7] ?? "", "pack:harness-extras"),
      ]);
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(blocks()).toEqual([]);
    });

    it("prints no decision gate note when the lock records the gate as a kept core file", () => {
      const dir = freshProject();
      addToLock(dir, [entry(GATE_PATH, "core", "kept")]);
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([dir, "--check-update"]);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });

    it("prints no block for a project with no lock on Node 24", () => {
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([join(root, "empty"), "--check-update"]);
      expect(blocks()).toEqual([]);
    });

    it("adds the Node line on Node 22", () => {
      stubNode("22.13.0");
      vi.mocked(runCheckUpdate).mockReturnValue(0);
      main([join(root, "empty"), "--check-update"]);
      expect(block()).toBe(`${HEADING}\n  - ${NODE_TEXT}`);
    });

    it("prints no block when the check throws", () => {
      vi.mocked(runCheckUpdate).mockImplementation(() => {
        throw new Error("history unreadable");
      });
      expect(() => main([join(root, "empty"), "--check-update"])).toThrow();
      expect(block()).toBe("");
    });
  });

  describe("the decision gate note and the installed-packs ledger", () => {
    const LEDGER = ".groundwork/installed-packs.json";
    const PLUGIN_NOTE = `${PLUGIN_PREFIX} This project keeps its 9 guard hook copies and its /customize copy until you install the plugin (claude plugin marketplace add monte3l/m3l-plugins, then claude plugin install groundwork@monte3l --scope project) and re-run with --update --plugin-installed.`;

    function writeLedger(dir: string, text: string): void {
      mkdirSync(join(dir, ".groundwork"), { recursive: true });
      writeFileSync(join(dir, LEDGER), text);
    }

    const ledgerWith = (...names: string[]): string =>
      JSON.stringify({
        schemaVersion: 1,
        packs: names.map((name) => ({ name })),
      });

    it("a 1.x project with the gate recorded as core AND harness-extras in the ledger prints the plugin note only", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      writeLedger(dir, ledgerWith("harness-extras"));
      vi.mocked(runCheckUpdate).mockReturnValue(0);

      main([dir, "--check-update"]);

      expect(blocks()).toEqual([`${HEADING}\n  - ${PLUGIN_NOTE}`]);
    });

    it("the same project with a ledger that lists no harness-extras prints the gate note too (the ledger is what silences it)", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      writeLedger(dir, ledgerWith("quality"));
      vi.mocked(runCheckUpdate).mockReturnValue(0);

      main([dir, "--check-update"]);

      expect(blocks()).toEqual([
        `${HEADING}\n  - ${PLUGIN_NOTE}\n  - ${DECISION_GATE_TEXT}`,
      ]);
    });

    it("the same project with an empty ledger prints the gate note", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      writeLedger(dir, ledgerWith());
      vi.mocked(runCheckUpdate).mockReturnValue(0);

      main([dir, "--check-update"]);

      expect(block()).toContain(`  - ${DECISION_GATE_TEXT}`);
    });

    it("an unparseable ledger never fails the run", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      writeLedger(dir, "{not json");
      vi.mocked(runCheckUpdate).mockReturnValue(3);

      expect(main([dir, "--check-update"])).toBe(3);

      expect(block()).toContain(`  - ${PLUGIN_NOTE}`);
    });

    it("an unreadable ledger (a directory in its place) never fails the run", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      mkdirSync(join(dir, LEDGER), { recursive: true });
      vi.mocked(runCheckUpdate).mockReturnValue(3);

      expect(main([dir, "--check-update"])).toBe(3);

      expect(block()).toContain(`  - ${PLUGIN_NOTE}`);
    });
  });

  describe("--update", () => {
    it("prints the plugin and decision gate notes for an old project without --plugin-installed", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      vi.mocked(runUpdate).mockReturnValue(0);
      main([dir, "--update"]);
      expect(blocks()).toHaveLength(1);
      expect(block()).toContain(`  - ${PLUGIN_PREFIX}`);
      expect(block()).toContain("re-run with --update --plugin-installed.");
      expect(block()).toContain(`  - ${DECISION_GATE_TEXT}`);
    });

    it("drops the plugin note with --plugin-installed but keeps the decision gate note", () => {
      const dir = oldProject([entry(GATE_PATH)]);
      vi.mocked(runUpdate).mockReturnValue(0);
      main([dir, "--update", "--plugin-installed"]);
      expect(block()).not.toContain(PLUGIN_PREFIX);
      expect(block()).toContain(`  - ${DECISION_GATE_TEXT}`);
    });

    it("prints no block with --plugin-installed when nothing else applies", () => {
      const dir = oldProject();
      vi.mocked(runUpdate).mockReturnValue(0);
      main([dir, "--update", "--plugin-installed"]);
      expect(blocks()).toEqual([]);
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
    const WARNING = "warning: could not read .groundwork/groundwork.lock.json";

    function warningLines(): string[] {
      return warn.mock.calls
        .map((call) => String(call[0]))
        .filter((text) => text.startsWith(WARNING));
    }

    it("keeps --check-update's code and stdout, and warns once", () => {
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
      expect(block()).not.toContain(PLUGIN_PREFIX);
    });

    it("keeps --update's result, warns once and prints no plugin or gate note", () => {
      const dir = freshProject();
      vi.mocked(readLock).mockImplementation(() => {
        throw new Error("boom");
      });
      vi.mocked(runUpdate).mockReturnValue(0);
      expect(main([dir, "--update"])).toBe(0);
      const lines = warningLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("boom");
      expect(block()).not.toContain(PLUGIN_PREFIX);
      expect(block()).not.toContain(DECISION_GATE_TEXT);
    });
  });

  describe("a lock that is there but unusable", () => {
    const BAD_LOCKS = [
      ["invalid JSON", "{not json"],
      ["the wrong schema", '{"schemaVersion":999}\n'],
    ] as const;

    /** A project directory whose lock file holds `text`. */
    function projectWithLock(text: string): string {
      const dir = join(root, "badlock");
      mkdirSync(join(dir, ".groundwork"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{"name":"legacy","version":"1.0.0"}\n',
      );
      writeFileSync(join(dir, LOCK_FILE), text);
      return dir;
    }

    /** The note `readLock` gives for `dir`, which a user must see once. */
    function lockNote(dir: string): string {
      const read = readLock(dir);
      if (!("note" in read)) throw new Error("fixture lock is usable");
      return read.note;
    }

    /** Runs `main` with the real update modes; everything printed, joined. */
    async function combinedOutput(argv: string[]): Promise<string> {
      const update =
        await vi.importActual<typeof UpdateModule>("../src/update.js");
      const check = await vi.importActual<typeof CheckUpdateModule>(
        "../src/check-update.js",
      );
      vi.mocked(runUpdate).mockImplementation(update.runUpdate);
      vi.mocked(runCheckUpdate).mockImplementation(check.runCheckUpdate);
      const error = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      let refusal = "";
      try {
        main(argv);
      } catch (caught) {
        // A refusal is part of the observed output below, not a test failure.
        refusal = caught instanceof Error ? caught.message : String(caught);
      }
      return [
        ...[warn, log, error].flatMap((spy) =>
          spy.mock.calls.map((call) => String(call[0])),
        ),
        refusal,
      ].join("\n");
    }

    const occurrences = (text: string, part: string): number =>
      text.split(part).length - 1;

    describe.each(BAD_LOCKS)("%s", (_name, text) => {
      it("shows the note once for an adopt re-run", async () => {
        const dir = projectWithLock(text);
        const note = lockNote(dir);
        const output = await combinedOutput([dir, "--adopt"]);
        expect(output).toContain("adoption report ready");
        expect(occurrences(output, note)).toBe(1);
      });

      it("shows the note once for --add-pack on an adopted project", async () => {
        const dir = projectWithLock(text);
        main([dir, "--adopt"]);
        writeFileSync(join(dir, LOCK_FILE), text);
        warn.mockClear();
        log.mockClear();
        const note = lockNote(dir);
        const output = await combinedOutput([dir, "--add-pack", "github"]);
        expect(output).toContain("staged");
        expect(occurrences(output, note)).toBe(1);
      });

      // --update and --check-update refuse before they finish, naming the
      // lock's problem in the refusal, so no run reaches the notes: the
      // problem is told once, by the refusal, and no notes block follows.
      it.each(["--update", "--check-update"])(
        "%s refuses naming the lock's problem once and prints no notes block",
        async (flag) => {
          const dir = projectWithLock(text);
          const output = await combinedOutput([dir, flag]);
          expect(output).toContain("the project's lock cannot be used");
          expect(occurrences(output, `${LOCK_FILE} is invalid`)).toBe(1);
          expect(output).not.toContain(HEADING);
        },
      );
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
    });

    it("prints no block for --register-pack", () => {
      stubNode("22.13.0");
      main([oldProject(), "--register-pack", "licensing"]);
      expect(runRegisterPack).toHaveBeenCalledTimes(1);
      expect(block()).toBe("");
    });

    it("prints no block for --record-update", () => {
      stubNode("22.13.0");
      vi.mocked(runRecordUpdate).mockReturnValue(0);
      main([oldProject(), "--record-update"]);
      expect(runRecordUpdate).toHaveBeenCalledTimes(1);
      expect(block()).toBe("");
    });
  });
});
