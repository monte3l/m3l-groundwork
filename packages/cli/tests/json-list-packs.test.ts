// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--list-packs --json` and `--list-packs <dir> --json`: one JSON document on
 * stdout, built by an allowlist projection, in the report's own pack order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, templatesCoreDir } from "../src/main.js";
import { USAGE } from "../src/usage.js";
import { emitTemplate } from "../src/emit.js";
import { installPack, listPackNames, loadPack } from "../src/packs.js";
import { inspectPackInstallations } from "../src/pack-installation.js";
import { resolveCliVersion } from "../src/inventory.js";
import { writeAdoptedClone } from "./adopted-clone-fixtures.js";
import { bootstrapFresh } from "./update-classify-fixtures.js";

const TOKENS = { PROJECT_NAME: "acme", YEAR: "2026" };

let root: string;
let log: MockInstance<typeof console.log>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "json-list-packs-"));
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

interface PackEntry {
  name: string;
  modes: string[];
  summary: string;
  description: string;
  status?: string;
  source?: string;
  ledgerVersion?: string;
  files?: { present: string[]; absent: string[]; modified: string[] };
  wiring?: string;
}

interface Doc {
  schemaVersion: number;
  command: string;
  cliVersion: string;
  project?: { origin: string; evidence: string[] };
  packs: PackEntry[];
  notes?: string[];
}

/** Runs main() with `--json`, asserts one string reached stdout, returns it and its parse. */
function runJson(argv: string[]): { text: string; doc: Doc } {
  log.mockClear();
  const result: unknown = main(argv);
  expect(result).toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
  const text = String(log.mock.calls[0]?.[0]);
  return { text, doc: JSON.parse(text) as Doc };
}

/** A project built the way main-run.test.ts builds one: baseline plus packs, no lock. */
function bareProject(packs: string[]): string {
  const dir = join(root, "proj");
  emitTemplate(templatesCoreDir(), dir, TOKENS);
  for (const name of packs) installPack(loadPack(name), dir, TOKENS);
  return dir;
}

describe("--list-packs --json (no directory)", () => {
  it("prints one pretty-printed document ending in the newline console.log adds", () => {
    const { text, doc } = runJson(["--list-packs", "--json"]);
    expect(text).toBe(JSON.stringify(doc, null, 2));
    expect(text).not.toContain("\u001b");
  });

  it("starts with schemaVersion 1, command, cliVersion, then packs", () => {
    const { doc } = runJson(["--list-packs", "--json"]);
    expect(Object.keys(doc)).toEqual([
      "schemaVersion",
      "command",
      "cliVersion",
      "packs",
    ]);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.command).toBe("list-packs");
    expect(doc.cliVersion).toBe(resolveCliVersion());
  });

  it("lists every pack in listPackNames() order with name, modes, summary, description only", () => {
    const { doc } = runJson(["--list-packs", "--json"]);
    const expected = listPackNames().map((name) => {
      const { manifest } = loadPack(name);
      return {
        name: manifest.name,
        modes: [...manifest.modes],
        summary: manifest.summary,
        description: manifest.description,
      };
    });
    expect(expected.length).toBeGreaterThan(0);
    expect(doc.packs).toEqual(expected);
    for (const pack of doc.packs) {
      expect(Object.keys(pack)).toEqual([
        "name",
        "modes",
        "summary",
        "description",
      ]);
    }
  });

  it("order-sensitive: the pack names match listPackNames() exactly", () => {
    const { doc } = runJson(["--list-packs", "--json"]);
    expect(doc.packs.map((p) => p.name)).toEqual(listPackNames());
  });

  it("is selected by --json in any argument position", () => {
    const { doc } = runJson(["--json", "--list-packs"]);
    expect(doc.command).toBe("list-packs");
  });

  it("prints the help text, not JSON, with --help", () => {
    main(["--list-packs", "--json", "--help"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(USAGE);
  });

  it("prints the version, not JSON, with --version", () => {
    main(["--json", "--version"]);
    expect(log).toHaveBeenCalledWith(resolveCliVersion());
  });
});

describe("--list-packs <dir> --json", () => {
  it("starts with schemaVersion, command, cliVersion, project, packs, notes", () => {
    const dir = join(root, "b");
    bootstrapFresh(dir);
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    expect(Object.keys(doc)).toEqual([
      "schemaVersion",
      "command",
      "cliVersion",
      "project",
      "packs",
      "notes",
    ]);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.command).toBe("list-packs");
    expect(doc.cliVersion).toBe(resolveCliVersion());
  });

  it("reports the origin and its evidence even for a bootstrapped project", () => {
    const dir = join(root, "b");
    bootstrapFresh(dir, ["quality"]);
    const report = inspectPackInstallations(dir);
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    expect(doc.project?.origin).toBe("bootstrapped");
    expect(Object.keys(doc.project ?? {})).toEqual(["origin", "evidence"]);
    expect(doc.project?.evidence).toEqual([...report.origin.evidence]);
    expect(report.origin.evidence.length).toBeGreaterThan(0);
  });

  it("reports origin unknown with evidence for an unrecognized directory", () => {
    const dir = join(root, "empty");
    mkdirSync(dir);
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    expect(doc.project?.origin).toBe("unknown");
    expect(doc.project?.evidence.length).toBeGreaterThan(0);
  });

  it("projects each pack with the documented key order and pins an installed ledgered pack", () => {
    const dir = join(root, "b");
    bootstrapFresh(dir, ["quality"]);
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    const quality = doc.packs.find((p) => p.name === "quality");
    expect(quality).toMatchObject({
      status: "installed",
      source: "ledger",
      files: { absent: [], modified: [] },
    });
    expect(quality?.files?.present.length).toBeGreaterThan(0);
    expect(Object.keys(quality ?? {})).toEqual(
      expect.arrayContaining([
        "name",
        "modes",
        "summary",
        "description",
        "status",
        "source",
        "files",
        "wiring",
      ]),
    );
    const keys = Object.keys(quality ?? {}).filter(
      (k) => k !== "ledgerVersion",
    );
    expect(keys).toEqual([
      "name",
      "modes",
      "summary",
      "description",
      "status",
      "source",
      "files",
      "wiring",
    ]);
    expect(Object.keys(quality?.files ?? {})).toEqual([
      "present",
      "absent",
      "modified",
    ]);
    const other = doc.packs.find((p) => p.name === "worktrees");
    expect(other).toMatchObject({
      status: "not-installed",
      source: "detected",
    });
  });

  it("keeps the report's pack order and ignores the text table's status sort", () => {
    const dir = join(root, "b");
    bootstrapFresh(dir, ["worktrees"]);
    const report = inspectPackInstallations(dir);
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    expect(doc.packs.map((p) => p.name)).toEqual(
      report.packs.map((p) => p.name),
    );
    // The text form would sort the one installed pack first; JSON must not.
    expect(report.packs[0]?.name).not.toBe("worktrees");
    expect(doc.packs[0]?.name).not.toBe("worktrees");
    expect(doc.packs.find((p) => p.name === "worktrees")?.status).toBe(
      "installed",
    );
  });

  it("names the missing files of a partial pack and omits ledgerVersion when none is known", () => {
    const dir = bareProject(["licensing"]);
    rmSync(join(dir, "bin", "check-license-headers.mjs"));
    writeFileSync(join(dir, "REUSE.toml"), "# edited\n");
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    const licensing = doc.packs.find((p) => p.name === "licensing");
    expect(licensing?.status).toBe("partial");
    expect(licensing?.files?.absent).toEqual(["bin/check-license-headers.mjs"]);
    expect(licensing?.files?.modified).toEqual(["REUSE.toml"]);
    expect(Object.hasOwn(licensing ?? {}, "ledgerVersion")).toBe(false);
  });

  it("reports an outdated pack", () => {
    const dir = bareProject(["statusline"]);
    mkdirSync(join(dir, ".groundwork"), { recursive: true });
    writeFileSync(
      join(dir, ".groundwork", "installed-packs.json"),
      JSON.stringify({
        schemaVersion: 1,
        packs: [
          {
            name: "statusline",
            cliVersion: "0.0.1",
            manifestSha256: "0".repeat(64),
          },
        ],
      }),
    );
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    const statusline = doc.packs.find((p) => p.name === "statusline");
    expect(statusline?.status).toBe("outdated");
    expect(statusline?.ledgerVersion).toBe("0.0.1");
    const others = doc.packs.filter((p) => p.status !== "outdated");
    for (const other of others) {
      expect(Object.hasOwn(other, "ledgerVersion")).toBe(false);
    }
  });

  it("reports a ledger pack with a deleted file as damaged, listing it under absent, with no ledgerVersion", () => {
    const dir = join(root, "d");
    bootstrapFresh(dir, ["licensing"]);
    rmSync(join(dir, "bin", "check-license-headers.mjs"));
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    expect(doc.schemaVersion).toBe(1);
    const licensing = doc.packs.find((p) => p.name === "licensing");
    expect(licensing).toMatchObject({
      status: "damaged",
      source: "ledger",
      files: { absent: ["bin/check-license-headers.mjs"] },
    });
    expect(Object.hasOwn(licensing ?? {}, "ledgerVersion")).toBe(false);
  });

  it("lists every file of every pack, with no truncation like the text's (+N more)", () => {
    const dir = bareProject(["statusline"]);
    const removed = [
      ".claude/hooks/statusline-layout.mjs",
      ".claude/hooks/statusline.mjs",
      ".claude/skills/subagent-rows/hooks/row-format.mjs",
      ".claude/skills/subagent-rows/hooks/hooks.json",
      ".claude/skills/subagent-rows/hooks/register.mjs",
      ".claude/skills/subagent-rows/.claude-plugin/plugin.json",
    ];
    for (const rel of removed) rmSync(join(dir, rel));
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    const absent = doc.packs.find((p) => p.name === "statusline")?.files
      ?.absent;
    expect(absent).toEqual(expect.arrayContaining(removed));
    expect(absent?.length).toBeGreaterThanOrEqual(6);
  });

  it("carries the report's undetermined strings unchanged as notes", () => {
    const dir = bareProject([]);
    mkdirSync(join(dir, ".groundwork"), { recursive: true });
    writeFileSync(
      join(dir, ".groundwork", "installed-packs.json"),
      '{"schemaVersion":1}',
    );
    const report = inspectPackInstallations(dir);
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    expect(report.undetermined.length).toBeGreaterThan(0);
    expect(doc.notes).toEqual([...report.undetermined]);
  });

  it("emits notes: [] when nothing is undetermined", () => {
    const dir = join(root, "b");
    bootstrapFresh(dir);
    expect(runJson(["--list-packs", dir, "--json"]).doc.notes).toEqual([]);
  });

  it("round-trips a directory with control characters and quotes: strings carry the raw text", () => {
    const dir = join(root, "we ird'dir\u001bx");
    bootstrapFresh(dir, ["quality"]);
    const { text, doc } = runJson(["--list-packs", dir, "--json"]);
    expect(text).not.toContain("\u001b");
    expect(JSON.parse(text)).toEqual(doc);
    expect(doc.project?.origin).toBe("bootstrapped");
  });

  it("raises a usage error and prints nothing on stdout for a missing directory", () => {
    expect(() =>
      main(["--list-packs", join(root, "missing"), "--json"]),
    ).toThrowError(/is not an existing directory/);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("--list-packs <dir> on a clone of an adopted project (no inventory.json)", () => {
  it.each([
    ["with both reports", true],
    ["without the reports", false],
  ])("prints Project: adopted by groundwork %s", (_label, reports) => {
    const dir = join(root, "clone");
    writeAdoptedClone(dir, { reports });
    log.mockClear();
    main(["--list-packs", dir]);
    const out = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("Project: adopted by groundwork");
    expect(out).not.toContain("did not finish");
    expect(out).not.toContain("not set up by groundwork");
  });

  it.each([
    ["with both reports", true],
    ["without the reports", false],
  ])("reports project.origin adopted in --json %s", (_label, reports) => {
    const dir = join(root, "clone");
    writeAdoptedClone(dir, { reports });
    const { doc } = runJson(["--list-packs", dir, "--json"]);
    expect(doc.project?.origin).toBe("adopted");
  });
});
