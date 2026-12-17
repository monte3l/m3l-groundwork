// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--register-pack` records the release a project's pack copies match, not
 * blindly the running CLI's version. The shipped history holds no blobs for
 * the statusline files (hash-only), so the statusline integration tests mock
 * `loadTemplateHistory` with a synthetic history whose 1.6.0 hashes are those
 * of fabricated old copies written into a per-test mkdtemp project. The last
 * describe instead feeds the real shipped history and real tokenized packs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveCliVersion } from "../src/inventory.js";
import type * as InventoryModule from "../src/inventory.js";
import { parseArgs } from "../src/main.js";
import { templateFileHashes } from "../src/pack-installation.js";
import { loadPack, packManifestSha256 } from "../src/packs.js";
import {
  registeredPackVersion,
  runRegisterPack,
} from "../src/register-pack.js";
import { applyTokens } from "../src/tokens.js";
import { loadTemplateHistory } from "../src/template-history.js";
import type * as TemplateHistoryModule from "../src/template-history.js";
import type { TemplateHistory } from "../src/template-history.js";

const { loadTemplateHistory: realLoadTemplateHistory } = await vi.importActual<
  typeof TemplateHistoryModule
>("../src/template-history.js");

vi.mock("../src/template-history.js", async (importOriginal) => {
  const original = await importOriginal<typeof TemplateHistoryModule>();
  return { ...original, loadTemplateHistory: vi.fn() };
});

vi.mock("../src/inventory.js", async (importOriginal) => {
  const original = await importOriginal<typeof InventoryModule>();
  return { ...original, resolveCliVersion: vi.fn(original.resolveCliVersion) };
});

const { resolveCliVersion: realResolveCliVersion } = await vi.importActual<
  typeof InventoryModule
>("../src/inventory.js");

const LEDGER = ".groundwork/installed-packs.json";

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function history(
  versions: Record<string, Record<string, string> | null>,
  pack = "p",
  blobs: Record<string, string> = {},
): TemplateHistory {
  const out: Record<string, TemplateHistory["versions"][string]> = {};
  for (const [version, files] of Object.entries(versions)) {
    out[version] = {
      core: {},
      packs: files === null ? {} : { [pack]: { manifest: "m", files } },
    };
  }
  return { schemaVersion: 1, versions: out, blobs };
}

const RUNNING = { "a.txt": "r1", "b.txt": "r2" };

function version(
  present: Record<string, string>,
  hist: TemplateHistory | undefined,
  running: Record<string, string> = RUNNING,
  runningVersion = "1.8.2",
  texts: {
    contents?: Record<string, string>;
    runningBlobs?: Record<string, string>;
  } = {},
): string {
  return registeredPackVersion({
    name: "p",
    present,
    running,
    runningVersion,
    history: hist,
    contents: texts.contents ?? {},
    runningBlobs: texts.runningBlobs ?? {},
  });
}

describe("registeredPackVersion", () => {
  it("returns the older release whose hashes the project files match", () => {
    const h = history({ "1.6.0": { "a.txt": "o1", "b.txt": "o2" } });
    expect(version({ "a.txt": "o1", "b.txt": "o2" }, h)).toBe("1.6.0");
  });

  it("returns the oldest of several tied older releases", () => {
    const h = history({
      "1.7.0": { "a.txt": "o1" },
      "1.5.0": { "a.txt": "o1" },
      "1.6.0": { "a.txt": "o1" },
    });
    expect(version({ "a.txt": "o1" }, h)).toBe("1.5.0");
  });

  it("compares versions numerically, not lexically", () => {
    const h = history({
      "1.10.0": { "a.txt": "o1" },
      "1.9.0": { "a.txt": "o1" },
    });
    expect(version({ "a.txt": "o1" }, h, RUNNING, "1.11.0")).toBe("1.9.0");
  });

  it("prefers the higher-scoring release over an older lower-scoring one", () => {
    const h = history({
      "1.4.0": { "a.txt": "o1" },
      "1.6.0": { "a.txt": "o1", "b.txt": "o2" },
    });
    expect(version({ "a.txt": "o1", "b.txt": "o2" }, h)).toBe("1.6.0");
  });

  it("goes to the running version on a tie with an older release", () => {
    const h = history({ "1.6.0": { "a.txt": "r1" } });
    expect(version({ "a.txt": "r1" }, h)).toBe("1.8.2");
  });

  it("goes to the running version when a project file matches none", () => {
    const h = history({ "1.6.0": { "a.txt": "o1" } });
    expect(version({ "a.txt": "tailored" }, h)).toBe("1.8.2");
  });

  it("goes to the running version when nothing is present", () => {
    const h = history({ "1.6.0": { "a.txt": "o1" } });
    expect(version({}, h)).toBe("1.8.2");
  });

  it("goes to the running version when the history is undefined", () => {
    expect(version({ "a.txt": "o1" }, undefined)).toBe("1.8.2");
  });

  it.each(["1.8.2", "1.9.0", "2.0.0"])(
    "ignores the history release %s at or above the running version",
    (release) => {
      const h = history({ [release]: { "a.txt": "o1" } });
      expect(version({ "a.txt": "o1" }, h)).toBe("1.8.2");
    },
  );

  it.each(["unknown", "1.9.0-rc.1"])(
    "returns the non-plain running version %s even when an older release matches",
    (runningVersion) => {
      const h = history({ "1.6.0": { "a.txt": "o1" } });
      expect(version({ "a.txt": "o1" }, h, RUNNING, runningVersion)).toBe(
        runningVersion,
      );
    },
  );

  it.each(["1.6.0-rc.1", "latest", "1.6"])(
    "ignores the non-plain history version %s",
    (release) => {
      const h = history({ [release]: { "a.txt": "o1" } });
      expect(version({ "a.txt": "o1" }, h)).toBe("1.8.2");
    },
  );

  it("does not treat a release lacking the pack as a candidate", () => {
    const h = history({ "1.5.0": null, "1.6.0": { "a.txt": "o1" } });
    expect(version({ "a.txt": "o1" }, h)).toBe("1.6.0");
    expect(version({ "a.txt": "o1" }, history({ "1.5.0": null }))).toBe(
      "1.8.2",
    );
  });

  it("counts only files present in the project", () => {
    const h = history({
      "1.5.0": { "a.txt": "o1", "b.txt": "o2" },
      "1.6.0": { "a.txt": "x1", "b.txt": "x2" },
    });
    // b.txt is absent from `present`: only a.txt scores, and only 1.6.0 holds x1.
    expect(version({ "a.txt": "x1" }, h)).toBe("1.6.0");
  });

  it("keeps the running version when it outscores every older release", () => {
    const h = history({ "1.6.0": { "a.txt": "o1", "b.txt": "r2" } });
    expect(version({ "a.txt": "r1", "b.txt": "r2" }, h)).toBe("1.8.2");
  });
});

describe("registeredPackVersion with tokenized files", () => {
  const OLD = "old: __PROJECT_NAME__\n";
  const RUN = "run: __PROJECT_NAME__ __YEAR__\n";
  const oldBlobs = { [sha(OLD)]: OLD };
  const runBlobs = { [sha(RUN)]: RUN };

  it("matches the release whose tokenized text the emitted file fits, under any name", () => {
    const h = history({ "1.6.0": { "a.txt": sha(OLD) } }, "p", oldBlobs);
    const emitted = "old: acme\n";
    expect(
      version({ "a.txt": sha(emitted) }, h, RUNNING, "1.8.2", {
        contents: { "a.txt": emitted },
      }),
    ).toBe("1.6.0");
  });

  it("goes to the running version when the file fits both the running pack and an older release", () => {
    const h = history({ "1.6.0": { "a.txt": sha(RUN) } }, "p", runBlobs);
    const emitted = "run: acme 2026\n";
    expect(
      version({ "a.txt": sha(emitted) }, h, { "a.txt": sha(RUN) }, "1.8.2", {
        contents: { "a.txt": emitted },
        runningBlobs: runBlobs,
      }),
    ).toBe("1.8.2");
  });

  it("matches nothing when the file was edited outside the markers", () => {
    const h = history({ "1.6.0": { "a.txt": sha(OLD) } }, "p", oldBlobs);
    const edited = "old: acme\nextra line\n";
    expect(
      version({ "a.txt": sha(edited) }, h, RUNNING, "1.8.2", {
        contents: { "a.txt": edited },
      }),
    ).toBe("1.8.2");
  });

  it("compares by hash only when the candidate's text is not stored", () => {
    const h = history({ "1.6.0": { "a.txt": sha(OLD) } });
    const emitted = "old: acme\n";
    expect(
      version({ "a.txt": sha(emitted) }, h, RUNNING, "1.8.2", {
        contents: { "a.txt": emitted },
      }),
    ).toBe("1.8.2");
  });

  it("still matches a raw unsubstituted copy by hash", () => {
    const h = history({ "1.6.0": { "a.txt": sha(OLD) } }, "p", oldBlobs);
    expect(
      version({ "a.txt": sha(OLD) }, h, RUNNING, "1.8.2", {
        contents: { "a.txt": OLD },
      }),
    ).toBe("1.6.0");
  });
});

describe("--register-pack records the matching release", () => {
  let root: string;
  let project: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "register-pack-version-"));
    vi.mocked(resolveCliVersion).mockImplementation(realResolveCliVersion);
    project = join(root, "project");
    mkdirSync(project);
    writeFileSync(join(project, "package.json"), '{"name":"acme"}\n');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(loadTemplateHistory).mockReset();
    vi.mocked(resolveCliVersion).mockReset();
    rmSync(root, { recursive: true, force: true });
  });

  const paths = (): string[] =>
    Object.keys(templateFileHashes(loadPack("statusline").filesDir)).sort();

  /** Writes `contentOf(path)` for every statusline file; returns path -> sha. */
  function writeCopies(
    contentOf: (path: string) => string,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    for (const path of paths()) {
      const text = contentOf(path);
      const dest = join(project, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
      out[path] = sha(text);
    }
    return out;
  }

  function register(): string[] {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runRegisterPack(parseArgs([project, "--register-pack", "statusline"]));
    const lines = log.mock.calls.map(([line]) => String(line));
    log.mockRestore();
    return lines;
  }

  interface Entry {
    cliVersion: string;
    manifestSha256: string;
    files: { path: string }[];
  }

  function ledgerEntry(): Entry {
    const ledger = JSON.parse(readFileSync(join(project, LEDGER), "utf8")) as {
      packs: Entry[];
    };
    return ledger.packs[0] as Entry;
  }

  it("records the older release the copies match, and says so", () => {
    const old = writeCopies((path) => `old copy of ${path}\n`);
    vi.mocked(loadTemplateHistory).mockReturnValue({
      history: history({ "1.6.0": old }, "statusline"),
    });

    const lines = register();

    const entry = ledgerEntry();
    expect(entry.cliVersion).toBe("1.6.0");
    expect(entry.files.map((f) => f.path)).toEqual(paths());
    expect(entry.manifestSha256).toBe(
      packManifestSha256(loadPack("statusline").manifest),
    );
    expect(lines).toContain(
      `registered statusline: ${String(paths().length)} files recorded; its files match release 1.6.0`,
    );
  });

  it("records the running version, with no suffix, for the running copies", () => {
    const old = Object.fromEntries(
      paths().map((path) => [path, sha(`old copy of ${path}\n`)]),
    );
    vi.mocked(loadTemplateHistory).mockReturnValue({
      history: history({ "1.6.0": old }, "statusline"),
    });
    const { filesDir } = loadPack("statusline");
    for (const path of paths()) {
      const dest = join(project, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(join(filesDir, ...path.split("/"))));
    }

    const lines = register();

    expect(ledgerEntry().cliVersion).toBe(resolveCliVersion());
    expect(lines).toContain(
      `registered statusline: ${String(paths().length)} files recorded`,
    );
    expect(lines.join("\n")).not.toContain("its files match");
  });

  it("says its files match no recorded release when no candidate matches any present file", () => {
    const old = Object.fromEntries(
      paths().map((path) => [path, sha(`old copy of ${path}\n`)]),
    );
    writeCopies((path) => `locally edited ${path}\n`);
    vi.mocked(loadTemplateHistory).mockReturnValue({
      history: history({ "1.6.0": old }, "statusline"),
    });

    const lines = register();

    expect(ledgerEntry().cliVersion).toBe(resolveCliVersion());
    expect(lines).toContain(
      `registered statusline: ${String(paths().length)} files recorded; its files match no recorded release (recorded as ${resolveCliVersion()})`,
    );
  });

  it("prints a note when the running version is not a plain release", () => {
    const old = writeCopies((path) => `old copy of ${path}\n`);
    vi.mocked(loadTemplateHistory).mockReturnValue({
      history: history({ "1.6.0": old }, "statusline"),
    });
    vi.mocked(resolveCliVersion).mockReturnValue("0.0.0-dev");

    const lines = register();

    expect(ledgerEntry().cliVersion).toBe("0.0.0-dev");
    expect(lines).toContain(
      "note: CLI version 0.0.0-dev is not a plain release -- packs were registered as 0.0.0-dev without matching the template history",
    );
  });

  it("registers with the running version and prints the note when the history is unreadable", () => {
    writeCopies((path) => `old copy of ${path}\n`);
    vi.mocked(loadTemplateHistory).mockReturnValue({
      note: "the template history is gone",
    });

    const lines = register();

    expect(ledgerEntry().cliVersion).toBe(resolveCliVersion());
    expect(lines).toContain(
      `note: the template history is gone; packs were registered as ${resolveCliVersion()}`,
    );
    expect(lines.join("\n")).not.toContain("its files match release");
  });
});

describe("--register-pack with the shipped history and tokenized packs", () => {
  let root: string;
  let project: string;
  const shipped = realLoadTemplateHistory();
  if (!("history" in shipped)) throw new Error("shipped history unreadable");
  const shippedHistory = shipped.history;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "register-pack-tokenized-"));
    vi.mocked(resolveCliVersion).mockImplementation(realResolveCliVersion);
    vi.mocked(loadTemplateHistory).mockReturnValue(shipped);
    project = join(root, "project");
    mkdirSync(project);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(loadTemplateHistory).mockReset();
    vi.mocked(resolveCliVersion).mockReset();
    rmSync(root, { recursive: true, force: true });
  });

  function put(path: string, text: string): void {
    const dest = join(project, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
  }

  /** Writes the stored-text files of `release`, rendered under `name`. */
  function renderRelease(pack: string, release: string, name: string): void {
    const running = templateFileHashes(loadPack(pack).filesDir);
    const files = shippedHistory.versions[release]?.packs[pack]?.files ?? {};
    for (const [path, hash] of Object.entries(files)) {
      const text = shippedHistory.blobs[hash];
      if (Object.hasOwn(running, path) && text !== undefined) {
        put(path, applyTokens(text, { PROJECT_NAME: name }));
      }
    }
  }

  function renderRunning(pack: string): void {
    const { filesDir } = loadPack(pack);
    for (const path of Object.keys(templateFileHashes(filesDir))) {
      const text = readFileSync(join(filesDir, ...path.split("/")), "utf8");
      put(path, applyTokens(text, { PROJECT_NAME: "acme", YEAR: "2026" }));
    }
  }

  function register(pack: string): { recorded: string; lines: string[] } {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runRegisterPack(parseArgs([project, "--register-pack", pack]));
    const lines = log.mock.calls.map(([line]) => String(line));
    log.mockRestore();
    const ledger = JSON.parse(readFileSync(join(project, LEDGER), "utf8")) as {
      packs: { cliVersion: string }[];
    };
    return { recorded: ledger.packs[0]?.cliVersion ?? "", lines };
  }

  it.each([
    ["licensing", "1.5.0", "1.0.5"],
    ["licensing", "1.6.0", "1.6.0"],
    ["publishing", "1.3.2", "1.3.1"],
    ["publishing", "1.5.0", "1.4.0"],
    ["publishing", "1.7.0", "1.7.0"],
  ])("records %s emitted by release %s as %s", (pack, release, expected) => {
    writeFileSync(join(project, "package.json"), '{"name":"acme"}\n');
    renderRelease(pack, release, "acme");

    const { recorded, lines } = register(pack);

    expect(recorded).toBe(expected);
    expect(lines.join("\n")).toContain(`; its files match release ${expected}`);
  });

  it("records the release when the files carry a name package.json no longer has", () => {
    writeFileSync(join(project, "package.json"), '{"name":"renamed"}\n');
    renderRelease("licensing", "1.5.0", "acme");

    const { recorded, lines } = register("licensing");

    expect(recorded).toBe("1.0.5");
    expect(lines.join("\n")).toContain("; its files match release 1.0.5");
  });

  it.each(["licensing", "publishing", "devcontainer"])(
    "records the running version for %s copied from the running pack",
    (pack) => {
      writeFileSync(join(project, "package.json"), '{"name":"acme"}\n');
      renderRunning(pack);

      const { recorded, lines } = register(pack);

      expect(recorded).toBe(resolveCliVersion());
      expect(lines.join("\n")).not.toContain("its files match");
    },
  );
});
