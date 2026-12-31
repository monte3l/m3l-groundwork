// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * A valid `.groundwork/groundwork.lock.json` decides a project's origin before
 * the bootstrap markers do, so a fresh project that later dropped
 * `bin/verify.mjs` and the verify-steps files is still `bootstrapped`, and
 * `classifyProjectOrigin` agrees with `updateOrigin`. Fixtures are real
 * emitted trees in per-test mkdtemp sandboxes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAddPack } from "../src/add-pack.js";
import { emitTemplate } from "../src/emit.js";
import { buildLock, LOCK_FILE, serializeLock } from "../src/lock.js";
import { CliUsageError, parseArgs, templatesCoreDir } from "../src/main.js";
import { formatPackStatus } from "../src/list-packs-format.js";
import {
  classifyProjectOrigin,
  inspectPackInstallations,
} from "../src/pack-installation.js";
import { updateOrigin } from "../src/update-common.js";
import { lockText, writeFiles } from "./adopted-clone-fixtures.js";

const TOKENS = { PROJECT_NAME: "acme", YEAR: "2026" };
const DROPPED = [
  "bin/verify.mjs",
  "bin/lib/verify-steps.mjs",
  "bin/lib/verify-steps.packs.json",
];

let root: string;
let dir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "project-origin-lock-"));
  dir = join(root, "project");
  mkdirSync(dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** A lock shaped like a real fresh project that was later updated. */
function mentorLock(origin: "fresh" | "adopt" = "fresh"): string {
  return serializeLock(
    buildLock({
      baseVersion: "1.9.0",
      origin,
      tokens: { PROJECT_NAME: "acme", YEAR: "2026" },
      via: "update",
      updatedAt: "2026-01-01T00:00:00.000Z",
      skip: [...DROPPED, ".claude/settings.json"],
      files: [],
    }),
  );
}

/** The mentor-shaped project: the real baseline, `bin/` gone, a fresh lock. */
function mentorProject(): string {
  emitTemplate(templatesCoreDir(), dir, TOKENS);
  rmSync(join(dir, "bin"), { recursive: true, force: true });
  writeFiles(dir, { [LOCK_FILE]: mentorLock() });
  return dir;
}

describe("classifyProjectOrigin: a valid lock decides before the markers", () => {
  it("is bootstrapped for a fresh lock when the markers are gone, naming the lock in the evidence", () => {
    mentorProject();
    const origin = classifyProjectOrigin(dir);
    expect(origin.kind).toBe("bootstrapped");
    expect(origin.evidence).toContain(`${LOCK_FILE} found (origin fresh)`);
  });

  it("is bootstrapped for a fresh lock alone in an otherwise empty project", () => {
    writeFiles(dir, { [LOCK_FILE]: mentorLock() });
    expect(classifyProjectOrigin(dir).kind).toBe("bootstrapped");
  });

  it("is adopted for an adopt lock when the markers are gone, naming the lock in the evidence", () => {
    writeFiles(dir, { [LOCK_FILE]: mentorLock("adopt") });
    const origin = classifyProjectOrigin(dir);
    expect(origin.kind).toBe("adopted");
    expect(origin.evidence.some((l) => l.includes(LOCK_FILE))).toBe(true);
  });

  it("is adopted for an adopt lock beside an invalid inventory.json ({})", () => {
    writeFiles(dir, {
      [LOCK_FILE]: mentorLock("adopt"),
      ".groundwork/inventory.json": "{}",
    });
    expect(classifyProjectOrigin(dir).kind).toBe("adopted");
  });

  it("is bootstrapped for a fresh lock beside an invalid inventory.json ({})", () => {
    writeFiles(dir, {
      [LOCK_FILE]: mentorLock(),
      ".groundwork/inventory.json": "{}",
    });
    expect(classifyProjectOrigin(dir).kind).toBe("bootstrapped");
  });
});

describe("classifyProjectOrigin: unchanged outcomes", () => {
  it("a valid inventory wins and is adopted, even beside a fresh lock", () => {
    writeFiles(dir, {
      [LOCK_FILE]: mentorLock(),
      ".groundwork/inventory.json": JSON.stringify({ schemaVersion: 6 }),
    });
    expect(classifyProjectOrigin(dir).kind).toBe("adopted");
  });

  it("a fresh lock plus adopt leftovers is interrupted-adopt", () => {
    writeFiles(dir, {
      [LOCK_FILE]: mentorLock(),
      ".groundwork/adoption-report.md": "# report\n",
    });
    expect(classifyProjectOrigin(dir).kind).toBe("interrupted-adopt");
  });

  it("no lock and missing markers is unknown", () => {
    emitTemplate(templatesCoreDir(), dir, TOKENS);
    rmSync(join(dir, "bin"), { recursive: true, force: true });
    expect(classifyProjectOrigin(dir).kind).toBe("unknown");
  });

  it("an invalid lock and missing markers is unknown", () => {
    writeFiles(dir, { [LOCK_FILE]: "not json" });
    expect(classifyProjectOrigin(dir).kind).toBe("unknown");
  });

  it("a symlinked lock and missing markers is unknown, with an undetermined note", () => {
    writeFiles(dir, { "elsewhere/lock.json": lockText("fresh") });
    mkdirSync(join(dir, ".groundwork"), { recursive: true });
    symlinkSync(join(dir, "elsewhere/lock.json"), join(dir, LOCK_FILE));
    expect(classifyProjectOrigin(dir).kind).toBe("unknown");
    const report = inspectPackInstallations(dir);
    expect(report.undetermined.some((n) => n.includes(LOCK_FILE))).toBe(true);
  });

  it("an adopt lock beside an invalid inventory and all four markers is adopted (the lock outranks the markers)", () => {
    emitTemplate(templatesCoreDir(), dir, TOKENS);
    writeFiles(dir, {
      [LOCK_FILE]: mentorLock("adopt"),
      ".groundwork/inventory.json": "{}",
    });
    expect(classifyProjectOrigin(dir).kind).toBe("adopted");
  });

  it("all markers and no lock is bootstrapped", () => {
    emitTemplate(templatesCoreDir(), dir, TOKENS);
    expect(classifyProjectOrigin(dir).kind).toBe("bootstrapped");
  });

  it("an empty directory is unknown", () => {
    expect(classifyProjectOrigin(dir).kind).toBe("unknown");
  });
});

describe("agreement with updateOrigin", () => {
  it.each([
    ["a mentor-shaped fresh project", "fresh", "fresh"],
    ["an adopt lock without markers", "adopt", "adopted"],
  ] as const)("%s", (_label, origin, expected) => {
    writeFiles(dir, { [LOCK_FILE]: mentorLock(origin) });
    const lock = buildLock({
      baseVersion: "1.9.0",
      origin,
      tokens: {},
      via: "update",
      updatedAt: "2026-01-01T00:00:00.000Z",
      skip: [],
      files: [],
    });
    const kind = classifyProjectOrigin(dir).kind;
    expect(updateOrigin(dir, lock)).toBe(expected);
    // Without a passed lock, updateOrigin falls back to the classification.
    expect(updateOrigin(dir, undefined)).toBe(expected);
    expect(kind).toBe(expected === "fresh" ? "bootstrapped" : "adopted");
  });
});

describe("wiring of a bootstrapped project with absent wiring files", () => {
  it("reports no undetermined notes and no pack as undetermined", () => {
    mentorProject();
    const report = inspectPackInstallations(dir);
    expect(report.origin.kind).toBe("bootstrapped");
    expect(report.undetermined).toEqual([]);
    const statuses = report.packs.map((p) => p.status.status);
    expect(statuses).not.toContain("undetermined");
    const noFiles = report.packs.filter(
      (p) =>
        p.status.files.present.length === 0 &&
        p.status.files.modified.length === 0,
    );
    expect(noFiles.length).toBeGreaterThan(0);
    for (const pack of noFiles) {
      if (pack.status.wiring === "not-applicable") continue;
      expect(pack.status.wiring).toBe("absent");
      expect(pack.status.status).toBe("not-installed");
    }
  });

  it("an absent .claude/settings.json is wiring absent, not unknown", () => {
    mentorProject();
    rmSync(join(dir, ".claude/settings.json"));
    const report = inspectPackInstallations(dir);
    expect(report.origin.kind).toBe("bootstrapped");
    expect(report.undetermined).toEqual([]);
    expect(report.packs.map((p) => p.status.wiring)).not.toContain("unknown");
  });

  it("a missing package.json keeps wiring unknown with a note", () => {
    mentorProject();
    rmSync(join(dir, "package.json"));
    const report = inspectPackInstallations(dir);
    expect(report.origin.kind).toBe("bootstrapped");
    expect(report.undetermined.some((n) => n.includes("package.json"))).toBe(
      true,
    );
    expect(report.packs.map((p) => p.status.wiring)).toContain("unknown");
  });

  it("a symlinked wiring file stays unknown with a note", () => {
    mentorProject();
    writeFiles(dir, { "elsewhere/settings.json": "{}\n" });
    rmSync(join(dir, ".claude/settings.json"));
    symlinkSync(
      join(dir, "elsewhere/settings.json"),
      join(dir, ".claude/settings.json"),
    );
    const report = inspectPackInstallations(dir);
    expect(report.origin.kind).toBe("bootstrapped");
    expect(report.undetermined.length).toBeGreaterThan(0);
    expect(report.packs.map((p) => p.status.wiring)).toContain("unknown");
  });
});

describe("a symlinked lock beside an invalid inventory.json", () => {
  function symlinkedLockProject(markers: boolean): void {
    if (markers) emitTemplate(templatesCoreDir(), dir, TOKENS);
    writeFiles(dir, {
      "elsewhere/lock.json": mentorLock("adopt"),
      ".groundwork/inventory.json": "{}",
    });
    symlinkSync(join(dir, "elsewhere/lock.json"), join(dir, LOCK_FILE));
  }
  const count = (lines: readonly string[]): number =>
    lines.filter((l) => l.includes(LOCK_FILE)).length;

  it("with all markers stays bootstrapped, naming the lock once in the evidence and once in the notes", () => {
    symlinkedLockProject(true);
    const report = inspectPackInstallations(dir);
    expect(report.origin.kind).toBe("bootstrapped");
    expect(count(report.origin.evidence)).toBe(1);
    expect(count(report.undetermined)).toBe(1);
  });

  it("with the markers gone is unknown, notes the lock and reports no pack not-installed", () => {
    symlinkedLockProject(false);
    const report = inspectPackInstallations(dir);
    expect(report.origin.kind).toBe("unknown");
    expect(count(report.undetermined)).toBeGreaterThan(0);
    expect(report.packs.map((p) => p.status.status)).not.toContain(
      "not-installed",
    );
  });
});

describe("--add-pack and --list-packs on the mentor-shaped project", () => {
  it("stages statusline with origin bootstrapped and requiredMode fresh", () => {
    mentorProject();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    runAddPack(parseArgs([dir, "--add-pack", "statusline"]));
    const plan = JSON.parse(
      readFileSync(
        join(dir, ".groundwork/add-pack/statusline/plan.json"),
        "utf8",
      ),
    ) as { origin: { kind: string }; requiredMode: string };
    expect(plan.origin.kind).toBe("bootstrapped");
    expect(plan.requiredMode).toBe("fresh");
  });

  it("refuses quality while bin/lib/report.mjs is absent", () => {
    mentorProject();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    let thrown: unknown;
    try {
      runAddPack(parseArgs([dir, "--add-pack", "quality"]));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as CliUsageError).message).toMatch(
      /requires "bin\/lib\/report.mjs"/,
    );
  });

  it("--list-packs says the project was bootstrapped by groundwork", () => {
    mentorProject();
    const lines = formatPackStatus(inspectPackInstallations(dir), dir, 80);
    expect(lines[0]).toBe("Project: bootstrapped by groundwork");
  });
});
