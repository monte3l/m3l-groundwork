// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `classifyProject` when the lock records a base hash but the
 * `.groundwork/base/` snapshot cannot be used: the template history's blob,
 * token-applied, is recovered offline before `--fetch-base` or a bare hash.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyProject, resolveBaseBytes } from "../src/update-classify.js";
import { changeLockFiles } from "./update-fixtures.js";
import type { UpdateFileEntry } from "../src/update-classify.js";
import type { FetchedBase } from "../src/fetch-base.js";
import { buildTheirsTree } from "../src/theirs-tree.js";
import { planPluginCopies } from "../src/plugin-copies.js";
import type { TemplateHistory } from "../src/template-history.js";
import {
  EMPTY_HISTORY,
  TOKENS,
  bootstrapFresh,
  readLockOrThrow,
  sha256,
  simulateOlder,
} from "./update-classify-fixtures.js";

const PATH = "eslint.config.js";
const SNAPSHOT = `.groundwork/base/${PATH}.base`;
/** The older release's template text, tokenized. */
const BLOB = "export default [];\n// older for __PROJECT_NAME__\n";
/** What the older release emitted into the project. */
const EMITTED = "export default [];\n// older for acme\n";
const MINE = `${EMITTED}// mine\n`;

const historyOf = (
  blobs: Record<string, string>,
  core: Record<string, string> = { [PATH]: sha256(BLOB) },
): TemplateHistory => ({
  schemaVersion: 1,
  versions: { "1.0.0": { core, packs: {} } },
  blobs,
});
const WITH_BLOB = historyOf({ [sha256(BLOB)]: BLOB });

describe("classifyProject: base recovered from the template history", () => {
  let root: string;
  let project: string;
  /** How many times the --fetch-base fake was asked for a core file. */
  let fetchReads: number;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "update-classify-hist-"));
    project = join(root, "project");
    fetchReads = 0;
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function fetchFake(): FetchedBase {
    const core = new Map<string, Uint8Array>([
      [PATH, new TextEncoder().encode(EMITTED)],
    ]);
    const get = core.get.bind(core);
    core.get = (key: string): Uint8Array | undefined => {
      fetchReads += 1;
      return get(key);
    };
    return { version: "1.0.0", core, packs: new Map() };
  }

  /**
   * The theirs tree of a real unconfirmed update: the baseline no longer
   * emits the guards, so one the project holds is laid out from the plugin's
   * payload as a kept copy, with the source the plugin rules give it.
   */
  function theirsTree(
    lock: Parameters<typeof planPluginCopies>[0]["lock"],
    keptCopies: boolean,
  ): ReturnType<typeof buildTheirsTree> {
    return buildTheirsTree({
      tokens: TOKENS,
      packNames: [],
      ...(keptCopies
        ? {
            copies: planPluginCopies({
              targetDir: project,
              lock,
              ledger: [],
              confirmed: false,
            }),
          }
        : {}),
    });
  }

  function classify(
    history: TemplateHistory,
    overrides: Partial<Parameters<typeof classifyProject>[0]> = {},
    keptCopies = false,
  ): ReturnType<typeof classifyProject> {
    const lock = readLockOrThrow(project);
    const theirs = theirsTree(
      "lock" in overrides ? overrides.lock : lock,
      keptCopies,
    );
    try {
      return classifyProject({
        targetDir: project,
        lock,
        history,
        baseVersion: lock.baseVersion,
        ledgerPacks: [],
        tokens: TOKENS,
        theirsDir: theirs.dir,
        theirsSources: theirs.sources,
        migrations: [],
        runningVersion: "99.0.0",
        origin: "fresh",
        fetchedBase: fetchFake(),
        ...overrides,
      });
    } finally {
      theirs.cleanup();
    }
  }

  const entryOf = (
    result: ReturnType<typeof classifyProject>,
  ): UpdateFileEntry | undefined =>
    result.entries.find((entry) => entry.path === PATH);
  const notesFor = (
    result: ReturnType<typeof classifyProject>,
    kind: string,
  ): unknown[] =>
    result.notes.filter(
      (note) =>
        typeof note !== "string" && note.kind === kind && note.subject === PATH,
    );

  /** A project whose lock says the older release held EMITTED, edited or not. */
  function olderProject(edited?: string): void {
    bootstrapFresh(project);
    simulateOlder(project, PATH, EMITTED, edited);
  }

  describe("missing snapshot", () => {
    it("recovers the base from the history: merge, not review, and no base-hash-only note", () => {
      olderProject(MINE);
      rmSync(join(project, SNAPSHOT));
      const result = classify(WITH_BLOB, { fetchedBase: undefined });
      expect(entryOf(result)).toMatchObject({
        action: "merge",
        baseFrom: "history",
        baseSha256: sha256(EMITTED),
      });
      expect(notesFor(result, "base-hash-only")).toEqual([]);
      expect(notesFor(result, "base-snapshot-mismatch")).toEqual([]);
    });

    it("takes upstream when the project file is untouched since the base", () => {
      olderProject();
      rmSync(join(project, SNAPSHOT));
      const result = classify(WITH_BLOB);
      expect(entryOf(result)).toMatchObject({
        action: "take",
        baseFrom: "history",
      });
      expect(notesFor(result, "base-hash-only")).toEqual([]);
    });

    it("recovers without --fetch-base: the fetched release is never read", () => {
      olderProject(MINE);
      rmSync(join(project, SNAPSHOT));
      classify(WITH_BLOB);
      expect(fetchReads).toBe(0);
    });
  });

  describe("unreadable snapshot", () => {
    it("recovers the base from the history with no base-hash-only note", () => {
      olderProject(MINE);
      const snapshot = join(project, SNAPSHOT);
      rmSync(snapshot);
      writeFileSync(join(root, "elsewhere"), EMITTED);
      symlinkSync(join(root, "elsewhere"), snapshot);
      const result = classify(WITH_BLOB);
      expect(entryOf(result)).toMatchObject({
        action: "merge",
        baseFrom: "history",
      });
      expect(notesFor(result, "base-hash-only")).toEqual([]);
      expect(fetchReads).toBe(0);
    });
  });

  describe("snapshot that does not match the lock's hash", () => {
    it("is silent when history recovers the base: no notes, merge against the history's content", () => {
      olderProject(MINE);
      writeFileSync(join(project, SNAPSHOT), "tampered\n");
      const result = classify(WITH_BLOB);
      expect(notesFor(result, "base-snapshot-mismatch")).toEqual([]);
      expect(notesFor(result, "base-hash-only")).toEqual([]);
      expect(result.notes).toEqual([]);
      expect(entryOf(result)).toMatchObject({
        action: "merge",
        baseFrom: "history",
      });
      expect(fetchReads).toBe(0);
    });

    it("says only the hash is used when history cannot recover it", () => {
      olderProject(MINE);
      writeFileSync(join(project, SNAPSHOT), "tampered\n");
      const note = classify(EMPTY_HISTORY, { fetchedBase: undefined }).notes[0];
      expect(note).toMatchObject({
        kind: "base-snapshot-mismatch",
        text: expect.stringMatching(/only the hash is used$/) as unknown,
      });
    });
  });

  describe("where the history keeps the matching blob", () => {
    const missingSnapshot = (): void => {
      olderProject(MINE);
      rmSync(join(project, SNAPSHOT));
    };
    it("finds it under a pack's files entry", () => {
      missingSnapshot();
      const history: TemplateHistory = {
        schemaVersion: 1,
        versions: {
          "1.0.0": {
            core: {},
            packs: {
              quality: {
                manifest: sha256("m"),
                files: { [PATH]: sha256(BLOB) },
              },
            },
          },
        },
        blobs: { [sha256(BLOB)]: BLOB },
      };
      const result = classify(history, { fetchedBase: undefined });
      expect(entryOf(result)).toMatchObject({
        action: "merge",
        baseFrom: "history",
      });
      expect(result.notes).toEqual([]);
    });

    it("finds it under an older release than the newest one", () => {
      missingSnapshot();
      const history: TemplateHistory = {
        schemaVersion: 1,
        versions: {
          "0.9.0": { core: { [PATH]: sha256(BLOB) }, packs: {} },
          "1.0.0": { core: { [PATH]: sha256("newer\n") }, packs: {} },
          "1.1.0": { core: { [PATH]: sha256("newest\n") }, packs: {} },
        },
        blobs: {
          [sha256(BLOB)]: BLOB,
          [sha256("newer\n")]: "newer\n",
          [sha256("newest\n")]: "newest\n",
        },
      };
      const result = classify(history, { fetchedBase: undefined });
      expect(entryOf(result)).toMatchObject({
        action: "merge",
        baseFrom: "history",
      });
      expect(result.notes).toEqual([]);
    });
  });

  describe("history cannot recover the base", () => {
    it.each([
      ["the blob is not stored", historyOf({})],
      ["no blob hashes to the lock's hash", historyOf({ x: "unrelated\n" })],
      [
        "the history holds a blob that hashes differently once tokenized",
        historyOf({ [sha256("other __YEAR__\n")]: "other __YEAR__\n" }),
      ],
    ])(
      "behaves as before when %s: note, then a hash-only base",
      (_name, history) => {
        olderProject(MINE);
        rmSync(join(project, SNAPSHOT));
        const result = classify(history, { fetchedBase: undefined });
        expect(notesFor(result, "base-hash-only")).toHaveLength(1);
        expect(entryOf(result)).toMatchObject({
          action: "review",
          baseFrom: "lock",
        });
      },
    );

    it("still tries --fetch-base, whose matching bytes become the base", () => {
      olderProject(MINE);
      rmSync(join(project, SNAPSHOT));
      const result = classify(historyOf({}));
      expect(fetchReads).toBeGreaterThan(0);
      expect(entryOf(result)).toMatchObject({
        action: "merge",
        baseFrom: "lock",
      });
    });

    it("does not recover when the tokens differ from those the lock hashed", () => {
      olderProject(MINE);
      rmSync(join(project, SNAPSHOT));
      const result = classify(WITH_BLOB, {
        tokens: { ...TOKENS, PROJECT_NAME: "other" },
        fetchedBase: undefined,
      });
      expect(notesFor(result, "base-hash-only")).toHaveLength(1);
      expect(entryOf(result)?.baseFrom).toBe("lock");
    });

    it("keeps a mismatch note and the hash when a corrupt snapshot has no history behind it", () => {
      olderProject(MINE);
      writeFileSync(join(project, SNAPSHOT), "tampered\n");
      const result = classify(EMPTY_HISTORY, { fetchedBase: undefined });
      expect(notesFor(result, "base-snapshot-mismatch")).toHaveLength(1);
      expect(entryOf(result)).toMatchObject({
        action: "review",
        baseFrom: "lock",
      });
    });
  });

  describe("a file that moved from a pack to the baseline (Group X2)", () => {
    const MOVED = ".claude/hooks/guard-readonly-bash.mjs";
    /** The lock says the running release; the pack file belongs to 1.0.0. */
    const FROM_1_0_0 = { baseVersion: "1.0.0", fetchedBase: undefined };
    const OLD =
      "// the pack's guard-readonly-bash, as the 1.x release shipped it\n";
    const OTHER = "// another pack's idea of the same path\n";
    const packsOf = (
      files: Record<string, Record<string, string>>,
    ): TemplateHistory["versions"][string]["packs"] =>
      Object.fromEntries(
        Object.entries(files).map(([name, recorded]) => [
          name,
          { manifest: sha256(name), files: recorded },
        ]),
      );
    const historyOfPacks = (
      files: Record<string, Record<string, string>>,
      blobs: Record<string, string> = {},
    ): TemplateHistory => ({
      schemaVersion: 1,
      versions: { "1.0.0": { core: {}, packs: packsOf(files) } },
      blobs,
    });
    const HASH_ONLY = historyOfPacks({
      "harness-extras": { [MOVED]: sha256(OLD) },
    });
    const WITH_OLD_BLOB = historyOfPacks(
      { "harness-extras": { [MOVED]: sha256(OLD) } },
      { [sha256(OLD)]: OLD },
    );

    /** A project that holds `text` at MOVED and whose lock has no record of it. */
    function movedProject(text: string | undefined): void {
      bootstrapFresh(project);
      changeLockFiles(project, (files) =>
        files.filter((file) => file.path !== MOVED),
      );
      if (text !== undefined) {
        mkdirSync(join(project, ".claude", "hooks"), { recursive: true });
        writeFileSync(join(project, MOVED), text);
      }
    }

    /** classify() with the kept copy laid out in the theirs tree. */
    const classifyMoved = (
      history: TemplateHistory,
      overrides: Partial<Parameters<typeof classifyProject>[0]> = FROM_1_0_0,
    ): ReturnType<typeof classifyProject> => classify(history, overrides, true);

    const movedEntry = (
      result: ReturnType<typeof classifyProject>,
    ): UpdateFileEntry | undefined =>
      result.entries.find((entry) => entry.path === MOVED);

    it.each([
      ["hash-only", HASH_ONLY],
      ["with its blob", WITH_OLD_BLOB],
    ])(
      "takes upstream for an unedited copy: the pack's hash is the base, %s",
      (_name, history) => {
        movedProject(OLD);
        expect(movedEntry(classifyMoved(history, FROM_1_0_0))).toMatchObject({
          action: "take",
          default: "apply",
          baseFrom: "history",
          baseSha256: sha256(OLD),
          source: "core",
        });
      },
    );

    it("applies the same rule when the project has no lock at all", () => {
      movedProject(OLD);
      expect(
        movedEntry(
          classifyMoved(HASH_ONLY, {
            lock: undefined,
            baseVersion: "1.0.0",
            fetchedBase: undefined,
          }),
        ),
      ).toMatchObject({
        action: "take",
        default: "apply",
        baseFrom: "history",
      });
    });

    it("asks for review, skipped by default, when the copy was edited (hash-only base)", () => {
      movedProject(`${OLD}// mine\n`);
      const entry = movedEntry(classifyMoved(HASH_ONLY, FROM_1_0_0));
      expect(entry).toMatchObject({ action: "review", default: "skip" });
      expect(entry?.reason).toMatch(
        /both sides changed it, and only the base's hash is known/u,
      );
    });

    it("still plans an add when the project lacks the file", () => {
      // A kept guard copy the project lacks is never laid out in the theirs
      // tree, so the add is shown on a path the baseline itself emits.
      const ABSENT = "lefthook.yml";
      bootstrapFresh(project);
      changeLockFiles(project, (files) =>
        files.filter((file) => file.path !== ABSENT),
      );
      rmSync(join(project, ABSENT));
      const result = classify(
        historyOfPacks({ "harness-extras": { [ABSENT]: sha256(OLD) } }),
        FROM_1_0_0,
      );
      expect(result.entries.find((e) => e.path === ABSENT)).toMatchObject({
        action: "add",
        source: "core",
      });
    });

    it("behaves as before when no pack of the base release records the path", () => {
      movedProject(OLD);
      const entry = movedEntry(
        classifyMoved(
          historyOfPacks({
            "harness-extras": { "other/file.txt": sha256(OLD) },
          }),
          FROM_1_0_0,
        ),
      );
      expect(entry).toMatchObject({ action: "review", default: "skip" });
      expect(entry?.reason).toMatch(/no base/u);
    });

    it("behaves as before when only another release's pack records the path", () => {
      movedProject(OLD);
      const history: TemplateHistory = {
        schemaVersion: 1,
        versions: {
          "1.0.0": { core: {}, packs: {} },
          "0.9.0": {
            core: {},
            packs: packsOf({ p: { [MOVED]: sha256(OLD) } }),
          },
        },
        blobs: {},
      };
      const entry = movedEntry(classifyMoved(history, FROM_1_0_0));
      expect(entry).toMatchObject({ action: "review", default: "skip" });
    });

    it("prefers the pack whose bytes the project has over the first by name", () => {
      movedProject(OLD);
      const history = historyOfPacks({
        "aaa-pack": { [MOVED]: sha256(OTHER) },
        "zzz-pack": { [MOVED]: sha256(OLD) },
      });
      expect(movedEntry(classifyMoved(history, FROM_1_0_0))).toMatchObject({
        action: "take",
        baseSha256: sha256(OLD),
      });
    });

    it("falls back to the first pack by name when none matches the project's bytes", () => {
      movedProject(`${OLD}// mine\n`);
      const history = historyOfPacks({
        "zzz-pack": { [MOVED]: sha256(OLD) },
        "aaa-pack": { [MOVED]: sha256(OTHER) },
      });
      expect(movedEntry(classifyMoved(history, FROM_1_0_0))).toMatchObject({
        action: "review",
        baseSha256: sha256(OTHER),
      });
    });

    describe("resolveBaseBytes agrees with classifyProject", () => {
      function baseBytes(history: TemplateHistory): Uint8Array | undefined {
        const lock = readLockOrThrow(project);
        const theirs = theirsTree(lock, true);
        try {
          return resolveBaseBytes(
            {
              targetDir: project,
              lock,
              history,
              baseVersion: "1.0.0",
              ledgerPacks: [],
              tokens: TOKENS,
              theirsDir: theirs.dir,
              theirsSources: theirs.sources,
              migrations: [],
              runningVersion: "99.0.0",
              origin: "fresh",
            },
            MOVED,
          );
        } finally {
          theirs.cleanup();
        }
      }

      it("returns the pack's bytes when the history keeps the blob", () => {
        movedProject(OLD);
        const bytes = baseBytes(WITH_OLD_BLOB);
        expect(
          bytes === undefined ? undefined : Buffer.from(bytes).toString("utf8"),
        ).toBe(OLD);
      });

      it("returns undefined when only the hash is known", () => {
        movedProject(OLD);
        expect(baseBytes(HASH_ONLY)).toBeUndefined();
      });
    });
  });

  describe("valid snapshot", () => {
    it("still wins: baseFrom snapshot, no notes, history not consulted", () => {
      olderProject(MINE);
      const result = classify(WITH_BLOB);
      expect(entryOf(result)).toMatchObject({
        action: "merge",
        baseFrom: "snapshot",
      });
      expect(notesFor(result, "base-hash-only")).toEqual([]);
      expect(notesFor(result, "base-snapshot-mismatch")).toEqual([]);
      expect(fetchReads).toBe(0);
    });
  });
});
