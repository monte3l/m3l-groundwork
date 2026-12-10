// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `m3l-groundwork <dir> --register-pack <name>...` (Jira M3L-238): records a
 * pack whose files are already in the project, writing only
 * `.groundwork/installed-packs.json`. Fixtures are real packs copied byte for
 * byte into a per-test mkdtemp sandbox; every refusal leaves the tree
 * byte-identical.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssertionError } from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chmodIneffective } from "./chmod-ineffective.js";
import { restoreDotfilePath } from "../src/assets.js";
import { resolveCliVersion } from "../src/inventory.js";
import { CliUsageError, main, parseArgs } from "../src/main.js";
import { inspectPackInstallations } from "../src/pack-installation.js";
import { loadPack, packManifestSha256 } from "../src/packs.js";
import {
  assertRegisterPackWriteScope,
  runRegisterPack,
} from "../src/register-pack.js";
import { snapshotTree } from "./add-pack-fixtures.js";

const LEDGER = ".groundwork/installed-packs.json";

/** The files `supply-chain` ships, pinned by hand (a pure file drop). */
const SUPPLY_CHAIN_FILES = [
  ".github/workflows/gitleaks.yml",
  ".github/workflows/osv-scanner.yml",
  ".github/workflows/scorecard.yml",
  ".gitleaks.toml",
];

let root: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "register-pack-"));
  project = join(root, "project");
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), '{"name":"acme"}\n');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function sha(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The pack's shipped files as project-relative path -> source file. */
function packSources(name: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else out.set(restoreDotfilePath(rel), join(dir, entry.name));
    }
  };
  walk(loadPack(name).filesDir, "");
  return out;
}

/** Copies a real pack's files byte for byte into the project, minus `except`. */
function copyPack(name: string, except: string[] = []): string[] {
  const copied: string[] = [];
  for (const [rel, source] of packSources(name)) {
    if (except.includes(rel)) continue;
    const dest = join(project, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(source));
    copied.push(rel);
  }
  return copied.sort();
}

interface LedgerFile {
  schemaVersion: number;
  packs: {
    name: string;
    installedAt: string;
    via: string;
    cliVersion: string;
    manifestSha256: string;
    files: { path: string; sha256: string }[];
    wiring: {
      applied: unknown[];
      skipped: { item: string; reason: string }[];
    };
    dropped: { path: string; reason: string }[];
  }[];
  [key: string]: unknown;
}

function readLedger(): LedgerFile {
  return JSON.parse(readFileSync(join(project, LEDGER), "utf8")) as LedgerFile;
}

function writeLedgerText(text: string): void {
  mkdirSync(join(project, ".groundwork"), { recursive: true });
  writeFileSync(join(project, LEDGER), text);
}

interface Captured {
  lines: string[];
  thrown: unknown;
}

function run(argv: string[]): Captured {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  let thrown: unknown;
  try {
    main(argv);
  } catch (error) {
    thrown = error;
  }
  const lines = logSpy.mock.calls.flatMap(([line]) => String(line).split("\n"));
  logSpy.mockRestore();
  return { lines, thrown };
}

function runOk(...extra: string[]): string[] {
  const { lines, thrown } = run([project, ...extra]);
  if (thrown !== undefined) throw thrown as Error;
  return lines;
}

function expectUsageError(argv: string[], ...patterns: RegExp[]): void {
  const { thrown } = run(argv);
  expect(thrown).toBeInstanceOf(CliUsageError);
  for (const pattern of patterns) {
    expect((thrown as Error).message).toMatch(pattern);
  }
}

/** Runs, expects a plain runtime error (not a usage error) and no writes. */
function expectRuntimeErrorUntouched(
  argv: string[],
  ...patterns: RegExp[]
): void {
  const before = snapshotTree(project);
  const { thrown } = run(argv);
  expect(thrown).toBeInstanceOf(Error);
  expect(thrown).not.toBeInstanceOf(CliUsageError);
  for (const pattern of patterns) {
    expect((thrown as Error).message).toMatch(pattern);
  }
  expect(snapshotTree(project)).toEqual(before);
}

describe("--register-pack: a full pack", () => {
  it("records every present file by its sha256, drops none, and writes only the ledger", () => {
    const copied = copyPack("supply-chain");
    expect(copied).toEqual(SUPPLY_CHAIN_FILES);
    const before = snapshotTree(project);

    runOk("--register-pack", "supply-chain");

    const after = snapshotTree(project);
    for (const [key, value] of Object.entries(before)) {
      expect(after[key], key).toBe(value);
    }
    expect(
      Object.keys(after)
        .filter((key) => !(key in before))
        .sort(),
    ).toEqual([".groundwork", ".groundwork/installed-packs.json"]);

    const ledger = readLedger();
    expect(ledger.schemaVersion).toBe(1);
    expect(ledger.packs).toHaveLength(1);
    const entry = ledger.packs[0];
    expect(entry?.name).toBe("supply-chain");
    expect(entry?.via).toBe("register");
    expect(entry?.cliVersion).toBe(resolveCliVersion());
    expect(entry?.manifestSha256).toBe(
      packManifestSha256(loadPack("supply-chain").manifest),
    );
    expect(Number.isNaN(Date.parse(entry?.installedAt ?? ""))).toBe(false);
    expect(entry?.files).toEqual(
      SUPPLY_CHAIN_FILES.map((path) => ({
        path,
        sha256: sha(readFileSync(join(project, path))),
      })),
    );
    expect(entry?.dropped).toEqual([]);
    expect(entry?.wiring.applied).toEqual([]);
    expect(entry?.wiring.skipped).toEqual([]);
  });

  it("prints one line per pack and the commit hint", () => {
    copyPack("supply-chain");
    const lines = runOk("--register-pack", "supply-chain");
    expect(lines).toContain("registered supply-chain: 4 files recorded");
    expect(lines).toContain(
      "next: commit .groundwork/installed-packs.json so every clone knows which packs the project has",
    );
  });

  it("registers a clone with no .groundwork/inventory.json", () => {
    copyPack("supply-chain");
    runOk("--register-pack", "supply-chain");
    expect(() =>
      statSync(join(project, ".groundwork/inventory.json")),
    ).toThrow();
    expect(readLedger().packs.map((p) => p.name)).toEqual(["supply-chain"]);
  });

  it("lists every wiring item of the manifest as skipped, not checked", () => {
    copyPack("quality");
    runOk("--register-pack", "quality");
    const entry = readLedger().packs[0];
    const skipped = entry?.wiring.skipped ?? [];
    expect(skipped.map((s) => s.item)).toContain("verifySteps:file-budget");
    for (const s of skipped) {
      expect(s.reason).toBe(
        "not checked: the pack was registered, not installed",
      );
    }
    expect(entry?.wiring.applied).toEqual([]);
  });
});

describe("--register-pack: a partial pack", () => {
  const ABSENT = [".github/workflows/scorecard.yml", ".gitleaks.toml"];

  it("records the present files and the absent ones as dropped", () => {
    copyPack("supply-chain", ABSENT);
    const lines = runOk("--register-pack", "supply-chain");

    const entry = readLedger().packs[0];
    expect(entry?.files.map((f) => f.path)).toEqual([
      ".github/workflows/gitleaks.yml",
      ".github/workflows/osv-scanner.yml",
    ]);
    expect(entry?.dropped).toEqual(
      ABSENT.map((path) => ({
        path,
        reason: "not in the project when the pack was registered",
      })),
    );
    expect(lines).toContain(
      "registered supply-chain: 2 files recorded, 2 not in the project (recorded as dropped)",
    );
  });

  it("is reported installed from the ledger, not damaged, by --list-packs inspection", () => {
    copyPack("supply-chain", ABSENT);
    runOk("--register-pack", "supply-chain");
    const report = inspectPackInstallations(project, ["supply-chain"]);
    const status = report.packs[0]?.status;
    expect(status?.status).toBe("installed");
    expect(status?.source).toBe("ledger");
  });
});

describe("--register-pack: the recorded hash is the project file's", () => {
  it("records a tailored file as-is, not the template's hash", () => {
    copyPack("supply-chain");
    const tailored = "# tailored by the project\n";
    writeFileSync(join(project, ".gitleaks.toml"), tailored);
    runOk("--register-pack", "supply-chain");
    const recorded = readLedger().packs[0]?.files.find(
      (f) => f.path === ".gitleaks.toml",
    );
    expect(recorded?.sha256).toBe(sha(tailored));
    const template = packSources("supply-chain").get(".gitleaks.toml") ?? "";
    expect(recorded?.sha256).not.toBe(sha(readFileSync(template)));
  });
});

describe("--register-pack: an existing ledger", () => {
  it("keeps another entry and an extra top-level key, appending new entries sorted", () => {
    copyPack("supply-chain");
    copyPack("quality");
    const existing = {
      schemaVersion: 1,
      extra: { keep: "me" },
      packs: [{ name: "github", files: [], marker: 7 }],
    };
    writeLedgerText(`${JSON.stringify(existing, null, 2)}\n`);

    runOk("--register-pack", "supply-chain", "--register-pack", "quality");

    const ledger = readLedger();
    expect(ledger["extra"]).toEqual({ keep: "me" });
    expect(ledger.schemaVersion).toBe(1);
    expect(ledger.packs.map((p) => p.name)).toEqual([
      "github",
      "quality",
      "supply-chain",
    ]);
    expect(ledger.packs[0]).toEqual(existing.packs[0]);
    expect(readFileSync(join(project, LEDGER), "utf8")).toBe(
      `${JSON.stringify(ledger, null, 2)}\n`,
    );
  });

  it.each([
    ["a non-object entry", "42"],
    ["an entry with no name", '{"files":[]}'],
    ["an entry whose name is not a string", '{"name":7}'],
  ])("registers fine beside %s and keeps it", (_label, entryJson) => {
    copyPack("supply-chain");
    writeLedgerText(`{"schemaVersion":1,"packs":[${entryJson}]}\n`);
    runOk("--register-pack", "supply-chain");
    const packs = readLedger().packs as unknown[];
    expect(packs).toHaveLength(2);
    expect(packs[0]).toEqual(JSON.parse(entryJson));
    expect((packs[1] as { name: string }).name).toBe("supply-chain");
  });

  it("de-duplicates a repeated name", () => {
    copyPack("supply-chain");
    runOk("--register-pack", "supply-chain", "--register-pack", "supply-chain");
    expect(readLedger().packs).toHaveLength(1);
  });

  it("leaves other files under .groundwork/ untouched", () => {
    copyPack("supply-chain");
    mkdirSync(join(project, ".groundwork"));
    writeFileSync(join(project, ".groundwork/answers.json"), "{}\n");
    const before = snapshotTree(project);
    runOk("--register-pack", "supply-chain");
    expect(snapshotTree(project)[".groundwork/answers.json"]).toBe(
      before[".groundwork/answers.json"],
    );
  });
});

describe("--register-pack: usage errors", () => {
  it("rejects a pack already in the ledger and points at --reinstall", () => {
    copyPack("supply-chain");
    writeLedgerText('{"schemaVersion":1,"packs":[{"name":"supply-chain"}]}\n');
    const before = snapshotTree(project);
    expectUsageError(
      [project, "--register-pack", "supply-chain"],
      /already recorded/,
      /--add-pack supply-chain --reinstall/,
    );
    expect(snapshotTree(project)).toEqual(before);
  });

  it("rejects an unknown pack and lists the available ones", () => {
    const before = snapshotTree(project);
    expectUsageError(
      [project, "--register-pack", "no-such-pack"],
      /no-such-pack/,
      /supply-chain/,
    );
    expect(snapshotTree(project)).toEqual(before);
  });

  it("rejects a missing target directory", () => {
    expectUsageError([join(root, "absent"), "--register-pack", "quality"]);
  });

  it("rejects a target that is a file", () => {
    expectUsageError([
      join(project, "package.json"),
      "--register-pack",
      "quality",
    ]);
  });

  it.each([
    ["--add-pack", ["--add-pack", "quality"]],
    ["--adopt", ["--adopt"]],
    ["--fresh", ["--fresh"]],
    ["--force", ["--force"]],
    ["--reinstall", ["--reinstall"]],
    ["--skip-install", ["--skip-install"]],
    ["--pack", ["--pack", "quality"]],
    ["--check-update", ["--check-update"]],
    ["--update", ["--update"]],
    ["--base-version", ["--base-version", "1.0.0"]],
    ["--fetch-base", ["--fetch-base"]],
    ["--json", ["--json"]],
    ["--list-packs", ["--list-packs"]],
  ])("rejects --register-pack combined with %s", (flag, extra) => {
    copyPack("quality");
    const before = snapshotTree(project);
    expectUsageError(
      [project, "--register-pack", "quality", ...extra],
      new RegExp(flag),
      /--register-pack/,
    );
    expect(snapshotTree(project)).toEqual(before);
  });
});

describe("--register-pack: runtime refusals write nothing", () => {
  it.each([
    ["invalid JSON", "{not json"],
    ["a wrong schemaVersion", '{"schemaVersion":2,"packs":[]}\n'],
    ["packs not an array", '{"schemaVersion":1,"packs":{}}\n'],
    [
      "an entry named __proto__",
      '{"schemaVersion":1,"packs":[{"name":"__proto__"}]}\n',
    ],
    [
      "an entry named constructor",
      '{"schemaVersion":1,"packs":[{"name":"constructor"}]}\n',
    ],
    [
      "an entry named prototype",
      '{"schemaVersion":1,"packs":[{"name":"prototype"}]}\n',
    ],
  ])(
    "refuses an invalid ledger (%s) and leaves it byte-identical",
    (_label, text) => {
      copyPack("supply-chain");
      writeLedgerText(text);
      expectRuntimeErrorUntouched(
        [project, "--register-pack", "supply-chain"],
        /\.groundwork\/installed-packs\.json/,
        /not a valid ledger/,
      );
      expect(readFileSync(join(project, LEDGER), "utf8")).toBe(text);
    },
  );

  it("does not quote the ledger content nor chain a SyntaxError", () => {
    copyPack("supply-chain");
    writeLedgerText("{MARKER-CONTENT");
    const { thrown } = run([project, "--register-pack", "supply-chain"]);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toContain("MARKER-CONTENT");
    expect((thrown as Error).cause).not.toBeInstanceOf(SyntaxError);
  });

  it("refuses a symlinked pack file and names its path", () => {
    copyPack("supply-chain", [".gitleaks.toml"]);
    writeFileSync(join(root, "elsewhere.toml"), "x\n");
    symlinkSync(join(root, "elsewhere.toml"), join(project, ".gitleaks.toml"));
    expectRuntimeErrorUntouched(
      [project, "--register-pack", "supply-chain"],
      /\.gitleaks\.toml/,
    );
  });

  it.skipIf(chmodIneffective)(
    "refuses an unreadable pack file, naming its path with a cause, and writes nothing",
    () => {
      copyPack("supply-chain");
      const unreadable = join(project, ".gitleaks.toml");
      chmodSync(unreadable, 0o000);
      try {
        const { thrown } = run([project, "--register-pack", "supply-chain"]);
        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).not.toBeInstanceOf(CliUsageError);
        expect((thrown as Error).message).toContain(".gitleaks.toml");
        expect((thrown as Error).cause).toBeInstanceOf(Error);
        expect(existsSync(join(project, ".groundwork"))).toBe(false);
      } finally {
        chmodSync(unreadable, 0o644);
      }
    },
  );

  it("refuses a pack file path that is a directory", () => {
    copyPack("supply-chain", [".gitleaks.toml"]);
    mkdirSync(join(project, ".gitleaks.toml"));
    expectRuntimeErrorUntouched(
      [project, "--register-pack", "supply-chain"],
      /\.gitleaks\.toml/,
    );
  });

  it("refuses a pack file behind a symlinked directory", () => {
    copyPack("supply-chain", [
      ".github/workflows/gitleaks.yml",
      ".github/workflows/osv-scanner.yml",
      ".github/workflows/scorecard.yml",
    ]);
    mkdirSync(join(root, "real-github"));
    symlinkSync(join(root, "real-github"), join(project, ".github"));
    expectRuntimeErrorUntouched(
      [project, "--register-pack", "supply-chain"],
      /\.github/,
    );
  });

  it("refuses when .groundwork is a symlink", () => {
    copyPack("supply-chain");
    mkdirSync(join(root, "real-gw"));
    symlinkSync(join(root, "real-gw"), join(project, ".groundwork"));
    expectRuntimeErrorUntouched(
      [project, "--register-pack", "supply-chain"],
      /\.groundwork/,
    );
    expect(readdirSync(join(root, "real-gw"))).toEqual([]);
  });

  it("refuses when the ledger path is a directory", () => {
    copyPack("supply-chain");
    mkdirSync(join(project, LEDGER), { recursive: true });
    expectRuntimeErrorUntouched(
      [project, "--register-pack", "supply-chain"],
      /installed-packs\.json/,
    );
  });

  it("refuses when none of the pack's files is in the project", () => {
    expectRuntimeErrorUntouched(
      [project, "--register-pack", "supply-chain"],
      /supply-chain/,
      /--add-pack supply-chain/,
    );
  });

  it("registers no pack when the second of two fails", () => {
    copyPack("supply-chain");
    // quality has no file in the project, so it fails its check; the first
    // (sorted: quality, then supply-chain) and the valid pack must both stay out.
    expectRuntimeErrorUntouched(
      [
        project,
        "--register-pack",
        "quality",
        "--register-pack",
        "supply-chain",
      ],
      /quality/,
    );
    expect(() => statSync(join(project, ".groundwork"))).toThrow();
  });

  it("registers no pack when the later one in sorted order fails", () => {
    copyPack("quality");
    // supply-chain sorts after quality and has no file in the project.
    expectRuntimeErrorUntouched(
      [
        project,
        "--register-pack",
        "quality",
        "--register-pack",
        "supply-chain",
      ],
      /supply-chain/,
    );
    expect(() => statSync(join(project, ".groundwork"))).toThrow();
  });
});

describe("runRegisterPack", () => {
  it("registers from parsed options", () => {
    copyPack("supply-chain");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    runRegisterPack(parseArgs([project, "--register-pack", "supply-chain"]));
    expect(readLedger().packs.map((p) => p.name)).toEqual(["supply-chain"]);
  });
});

describe("parseArgs --register-pack", () => {
  it("collects repeated names de-duplicated and sorted", () => {
    const options = parseArgs([
      project,
      "--register-pack",
      "quality",
      "--register-pack",
      "github",
      "--register-pack",
      "quality",
    ]);
    expect(options.registerPacks).toEqual(["github", "quality"]);
  });
});

describe("assertRegisterPackWriteScope", () => {
  const TARGET = "/work/app";

  it.each([
    [".groundwork/installed-packs.json"],
    [join(TARGET, ".groundwork", "installed-packs.json")],
  ])("accepts the ledger path %s", (path) => {
    expect(() => {
      assertRegisterPackWriteScope(TARGET, [path]);
    }).not.toThrow();
  });

  it("accepts an empty path list", () => {
    expect(() => {
      assertRegisterPackWriteScope(TARGET, []);
    }).not.toThrow();
  });

  it.each([
    ["a project file", join(TARGET, "package.json")],
    ["another .groundwork artifact", ".groundwork/inventory.json"],
    ["a ../ escape", ".groundwork/../package.json"],
    ["a look-alike directory", ".groundwork-evil/installed-packs.json"],
    ["a look-alike file", ".groundwork/installed-packs.json.evil"],
  ])("rejects %s", (_label, path) => {
    expect(() => {
      assertRegisterPackWriteScope(TARGET, [path]);
    }).toThrow(AssertionError);
  });
});
