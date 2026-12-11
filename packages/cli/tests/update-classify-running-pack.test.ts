// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `classifyProject` for a ledger pack installed by the running CLI itself
 * (the template history never records the running release, so its base is
 * the CLI's own copy) and for ledger `dropped` files.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyProject, resolveBaseBytes } from "../src/update-classify.js";
import type { ClassifyProjectInput } from "../src/update-classify.js";
import { buildTheirsTree } from "../src/theirs-tree.js";
import type { TemplateHistory } from "../src/template-history.js";
import { TOKENS, bootstrapFresh, sha256 } from "./update-classify-fixtures.js";

const RUNNING = "9.0.0";
const OLDER = "1.2.0";

let root: string;
let project: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "update-classify-running-"));
  project = join(root, "project");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** History recording `OLDER` with a pack file whose text differs from the CLI's. */
function historyWith(packPath: string): TemplateHistory {
  return {
    schemaVersion: 1,
    versions: {
      "1.0.0": { core: {}, packs: {} },
      [OLDER]: {
        core: {},
        packs: {
          quality: {
            manifest: sha256("m"),
            files: { [packPath]: sha256("an older release's text") },
          },
        },
      },
    },
    blobs: {},
  };
}

interface Scenario {
  readonly packPath: string;
  readonly input: ClassifyProjectInput;
  readonly cleanup: () => void;
}

/** A project with the quality pack, no lock, and a theirs tree of the CLI's pack. */
function scenario(extra: Partial<ClassifyProjectInput>): Scenario {
  bootstrapFresh(project, ["quality"]);
  rmSync(join(project, ".groundwork"), { recursive: true });
  const theirs = buildTheirsTree({ tokens: TOKENS, packNames: ["quality"] });
  const packPath = [...theirs.sources].find(
    ([, source]) => source === "pack:quality",
  )?.[0];
  if (packPath === undefined) throw new Error("fixture: no pack file");
  return {
    packPath,
    cleanup: theirs.cleanup,
    input: {
      targetDir: project,
      history: historyWith(packPath),
      baseVersion: "1.0.0",
      ledgerPacks: ["quality"],
      tokens: TOKENS,
      theirsDir: theirs.dir,
      theirsSources: theirs.sources,
      migrations: [],
      runningVersion: RUNNING,
      origin: "fresh",
      ...extra,
    },
  };
}

/** Runs `body` on a fresh scenario and cleans its theirs tree up. */
function run(
  extra: Partial<ClassifyProjectInput>,
  body: (s: Scenario) => void,
): void {
  const s = scenario(extra);
  try {
    body(s);
  } finally {
    s.cleanup();
  }
}

const entryAt = (
  s: Scenario,
  extra: Partial<ClassifyProjectInput> = {},
): ReturnType<typeof classifyProject>["entries"][number] | undefined =>
  classifyProject({ ...s.input, ...extra }).entries.find(
    (e) => e.path === s.packPath,
  );

const tailor = (s: Scenario): void => {
  const file = join(project, s.packPath);
  writeFileSync(file, `${readFileSync(file, "utf8")}\n# local\n`);
};

describe("a ledger pack at the running CLI's version", () => {
  const atRunning = { ledgerPackVersions: { quality: RUNNING } };

  it("keeps a tailored file (skip by default) instead of sending it to review", () => {
    run(atRunning, (s) => {
      tailor(s);
      expect(entryAt(s)).toMatchObject({
        action: "keep",
        default: "skip",
        baseFrom: "history",
      });
    });
  });

  it("calls an untouched file current", () => {
    run(atRunning, (s) => {
      expect(entryAt(s)?.action).toBe("current");
    });
  });

  it("keeps (not adds) a file absent from the project and not dropped", () => {
    run(atRunning, (s) => {
      unlinkSync(join(project, s.packPath));
      expect(entryAt(s)?.action).toBe("keep");
    });
  });

  it("also applies when the pack's version defaults to the base version", () => {
    run({ baseVersion: RUNNING }, (s) => {
      tailor(s);
      expect(entryAt(s)?.action).toBe("keep");
    });
  });

  it("resolves the base bytes to the theirs-tree file's bytes", () => {
    run(atRunning, (s) => {
      const base = resolveBaseBytes(s.input, s.packPath);
      expect(base).toBeDefined();
      const theirs = readFileSync(join(s.input.theirsDir, s.packPath));
      expect(Buffer.from(base ?? []).equals(theirs)).toBe(true);
    });
  });

  it("negative control: an older ledger version the history lacks still has no base", () => {
    run({ ledgerPackVersions: { quality: "1.1.0" } }, (s) => {
      tailor(s);
      expect(entryAt(s)).toMatchObject({ action: "review", baseFrom: null });
    });
  });
});

describe("ledger dropped files", () => {
  it.each([
    ["at the running version", RUNNING],
    ["at an older version the history records (theirs != base)", OLDER],
  ])("skips a dropped, absent file %s", (_label, version) => {
    run({ ledgerPackVersions: { quality: version } }, (s) => {
      unlinkSync(join(project, s.packPath));
      const entry = entryAt(s, {
        ledgerPackDropped: { quality: [s.packPath] },
      });
      expect(entry?.action).toBe("skip");
      expect(entry?.default).toBe("skip");
      expect(entry?.reason).toMatch(/quality/);
      expect(entry?.reason).toMatch(/dropped/);
    });
  });

  it("without the dropped list the same absent file is review at that older version", () => {
    run({ ledgerPackVersions: { quality: OLDER } }, (s) => {
      unlinkSync(join(project, s.packPath));
      expect(entryAt(s)?.action).toBe("review");
    });
  });

  it("classifies a dropped file that exists in the project normally", () => {
    run({ ledgerPackVersions: { quality: RUNNING } }, (s) => {
      tailor(s);
      const entry = entryAt(s, {
        ledgerPackDropped: { quality: [s.packPath] },
      });
      expect(entry?.action).toBe("keep");
    });
  });
});
