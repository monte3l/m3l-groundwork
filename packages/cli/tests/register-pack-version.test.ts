// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--register-pack` records the release a project's pack copies match, not
 * blindly the running CLI's version. The shipped history holds no blobs for
 * the statusline files (hash-only), so the integration tests mock
 * `loadTemplateHistory` with a synthetic history whose 1.6.0 hashes are those
 * of fabricated old copies written into a per-test mkdtemp project.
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
import { loadTemplateHistory } from "../src/template-history.js";
import type * as TemplateHistoryModule from "../src/template-history.js";
import type { TemplateHistory } from "../src/template-history.js";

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
): TemplateHistory {
  const out: Record<string, TemplateHistory["versions"][string]> = {};
  for (const [version, files] of Object.entries(versions)) {
    out[version] = {
      core: {},
      packs: files === null ? {} : { [pack]: { manifest: "m", files } },
    };
  }
  return { schemaVersion: 1, versions: out, blobs: {} };
}

const RUNNING = { "a.txt": "r1", "b.txt": "r2" };

function version(
  present: Record<string, string>,
  hist: TemplateHistory | undefined,
  running: Record<string, string> = RUNNING,
  runningVersion = "1.8.2",
): string {
  return registeredPackVersion({
    name: "p",
    present,
    running,
    runningVersion,
    history: hist,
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
