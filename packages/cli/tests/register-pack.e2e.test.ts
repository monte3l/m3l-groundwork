// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The `--register-pack` acceptance test (Jira M3L-238): runs the real built
 * CLI against a project that already holds a pack's files and asserts the one
 * guarantee that matters -- registering writes only
 * `.groundwork/installed-packs.json` and every other byte of the project stays
 * identical. No mocks.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const binPath = join(here, "..", "bin", "m3l-groundwork.mjs");
const packFilesDir = join(here, "..", "..", "..", "templates", "packs");

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[]): RunResult {
  const result = spawnSync("node", [binPath, ...args], { encoding: "utf8" });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/** relative path -> sha256 of every file under `root`. */
function snapshotTree(root: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(absPath);
        continue;
      }
      snapshot.set(
        relative(root, absPath),
        createHash("sha256").update(readFileSync(absPath)).digest("hex"),
      );
    }
  };
  visit(root);
  return snapshot;
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

interface Ledger {
  schemaVersion: number;
  packs: {
    name: string;
    via: string;
    files: { path: string; sha256: string }[];
    dropped: { path: string; reason: string }[];
  }[];
}

/** The `supply-chain` pack ships these four files, none of them tokenized. */
const FILES = [
  ".github/workflows/gitleaks.yml",
  ".github/workflows/osv-scanner.yml",
  ".github/workflows/scorecard.yml",
  ".gitleaks.toml",
];

describe("--register-pack end-to-end", () => {
  let root: string;
  let counter = 0;

  /** A project holding the named pack files (copied from the real pack). */
  function projectWith(files: string[]): string {
    const dir = join(root, `case-${String(counter++)}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), '{"name":"existing"}\n');
    for (const rel of files) {
      const dest = join(dir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(packFilesDir, "supply-chain", "files", rel), dest);
    }
    return dir;
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "m3l-groundwork-register-pack-e2e-"));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("registers a full pack: exit 0, project files unchanged, ledger written", () => {
    const dir = projectWith(FILES);
    const before = snapshotTree(dir);

    const result = run([dir, "--register-pack", "supply-chain"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "registered supply-chain: 4 files recorded",
    );
    expect(result.stdout).toContain(
      "next: commit .groundwork/installed-packs.json",
    );
    const after = snapshotTree(dir);
    for (const [path, hash] of before) {
      expect(after.get(path), path).toBe(hash);
    }
    expect([...after.keys()].filter((path) => !before.has(path))).toEqual([
      join(".groundwork", "installed-packs.json"),
    ]);

    const ledger = JSON.parse(
      readFileSync(join(dir, ".groundwork", "installed-packs.json"), "utf8"),
    ) as Ledger;
    expect(ledger.schemaVersion).toBe(1);
    expect(ledger.packs).toHaveLength(1);
    expect(ledger.packs[0]?.name).toBe("supply-chain");
    expect(ledger.packs[0]?.via).toBe("register");
    expect(ledger.packs[0]?.files).toEqual(
      FILES.map((path) => ({ path, sha256: sha256Of(join(dir, path)) })),
    );
    expect(ledger.packs[0]?.dropped).toEqual([]);
  });

  it("registers a partial pack: absent files are recorded as dropped", () => {
    const dir = projectWith(FILES.slice(0, 2));
    const before = snapshotTree(dir);

    const result = run([dir, "--register-pack", "supply-chain"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "registered supply-chain: 2 files recorded, 2 not in the project (recorded as dropped)",
    );
    const after = snapshotTree(dir);
    for (const [path, hash] of before) {
      expect(after.get(path), path).toBe(hash);
    }
    const ledger = JSON.parse(
      readFileSync(join(dir, ".groundwork", "installed-packs.json"), "utf8"),
    ) as Ledger;
    expect(ledger.packs[0]?.files.map((f) => f.path)).toEqual(
      FILES.slice(0, 2),
    );
    expect(ledger.packs[0]?.dropped.map((d) => d.path)).toEqual(FILES.slice(2));

    // The partial pack is listed as installed, not damaged.
    const listed = run([dir, "--list-packs", "--json"]);
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).not.toContain("damaged");
  });

  it("exits 2 on a usage error and writes nothing", () => {
    const dir = projectWith(FILES);
    const before = snapshotTree(dir);
    const result = run([dir, "--register-pack", "supply-chain", "--adopt"]);
    expect(result.status).toBe(2);
    expect(snapshotTree(dir)).toEqual(before);
  });

  it("exits 1 when none of the pack's files is in the project", () => {
    const dir = projectWith([]);
    const before = snapshotTree(dir);
    const result = run([dir, "--register-pack", "supply-chain"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--add-pack supply-chain");
    expect(snapshotTree(dir)).toEqual(before);
  });
});
