// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Adopt-mode, end-to-end, with every collaborator unmocked (adopt mode never
 * calls `gitInit`/`runInstall`).
 *
 * The fixture project carries a 1.x copy of the /customize skill under
 * `.claude/skills/customize/`, one data file of which (`pack-map.ts`) cannot
 * be read (`chmod 000`). Adopt mode no longer installs, classifies or stages
 * a /customize copy at all, so it must complete top to bottom: it does not
 * throw, it writes no `.groundwork/customize/`, its console output ends with
 * the plugin next step, `.groundwork/adoption-report.md` and `inventory.json`
 * both exist -- and, the guarantee this file exists to prove, NOTHING under
 * the project (`.claude/` included) is modified: same bytes, same mode, same
 * mtime, before and after.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  chmodSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import { main } from "../src/main.js";
import { chmodIneffective } from "./chmod-ineffective.js";

const SKILL_FILES = ["SKILL.md", "kind-facet-map.ts", "domain-map.ts"];
const UNREADABLE_DATA_FILE = "pack-map.ts";

/** One file's content hash, POSIX mode and mtime -- "unreadable" in place of a hash when the entry cannot be read, so comparing two snapshots of an untouched unreadable file still reports equal. */
function fingerprint(path: string): string {
  const stat = statSync(path);
  let hash: string;
  try {
    hash = createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    hash = "unreadable";
  }
  return `${hash}:${String(stat.mode)}:${String(stat.mtimeMs)}`;
}

/** Every file under `root`, EXCLUDING `.groundwork/` (adopt mode's own output directory), fingerprinted relative to `root`. */
function snapshotExcludingGroundwork(root: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      const rel = relative(root, abs);
      if (entry.isDirectory()) {
        if (rel === ".groundwork") {
          continue;
        }
        visit(abs);
        continue;
      }
      snapshot.set(rel, fingerprint(abs));
    }
  };
  visit(root);
  return snapshot;
}

describe("adopt mode (main()): an unreadable file in a project-owned /customize copy changes nothing", () => {
  let workDir: string;
  let projectDir: string;
  let packMapDest: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "adopt-unreadable-entry-"));
    projectDir = join(workDir, "project");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "package.json"),
      JSON.stringify({ name: "acme", type: "module" }, null, 2),
    );

    const destDir = join(projectDir, ".claude", "skills", "customize");
    mkdirSync(destDir, { recursive: true });
    for (const name of SKILL_FILES) {
      writeFileSync(join(destDir, name), `project-owned ${name}\n`);
    }
    packMapDest = join(destDir, UNREADABLE_DATA_FILE);
    writeFileSync(packMapDest, "project-owned pack-map\n");
    chmodSync(packMapDest, 0o000);
  });

  afterEach(() => {
    if (existsSync(packMapDest)) {
      chmodSync(packMapDest, 0o644);
    }
    rmSync(workDir, { recursive: true, force: true });
  });

  it.skipIf(chmodIneffective)(
    "completes the run, stages no .groundwork/customize/, prints the plugin next step, and leaves every project file exactly as it was",
    () => {
      const before = snapshotExcludingGroundwork(projectDir);

      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      let thrown: unknown;
      let output: string;
      try {
        main([projectDir]);
      } catch (error) {
        thrown = error;
      } finally {
        // Read the calls BEFORE mockRestore(), which also resets the history.
        output = logSpy.mock.calls
          .map((call) => call.map((arg) => String(arg)).join(" "))
          .join("\n");
        logSpy.mockRestore();
      }

      expect(thrown).toBeUndefined();

      expect(existsSync(join(projectDir, ".groundwork", "customize"))).toBe(
        false,
      );
      expect(output).toContain(
        "Next: install the groundwork plugin (claude plugin marketplace add monte3l/m3l-plugins, then claude plugin install groundwork@monte3l), open this project in Claude Code and run /groundwork:customize.",
      );
      expect(output).not.toContain("staged at .groundwork/customize/");

      expect(
        existsSync(join(projectDir, ".groundwork", "adoption-report.md")),
      ).toBe(true);
      expect(
        existsSync(join(projectDir, ".groundwork", "inventory.json")),
      ).toBe(true);

      const after = snapshotExcludingGroundwork(projectDir);
      expect(after).toEqual(before);
    },
  );
});
