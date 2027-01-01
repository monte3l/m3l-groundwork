// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { makeTgz } from "./tarball-fixture.js";

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const replayScript = join(repoRoot, "bin", "replay.mjs");
const TIMEOUT = 60_000;

type Mode =
  | "ok"
  | "refuse"
  | "crash"
  | "badlock"
  | "missed"
  | "lostrecord"
  | "missedadd"
  | "lostpack"
  | "conflict"
  | "pluginflag";

interface Finding {
  property: string;
  severity: string;
  repo: string;
  command: string;
  message: string;
}

interface Report {
  findings: Finding[];
  skipped: string[];
}

const sha = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** Versions the repository's own history records, bar the fake 1.0.0. */
const ownOtherReleases = Object.keys(
  (
    JSON.parse(
      readFileSync(
        join(repoRoot, "packages", "cli", "data", "template-history.json"),
        "utf8",
      ),
    ) as { versions: Record<string, unknown> }
  ).versions,
).filter((v) => v !== "1.0.0");

/**
 * The one script every fake CLI runs. `ROLE` and `MODE` are prepended as
 * constants; it uses string concatenation only, so it can sit in a template.
 */
const CLI_BODY = String.raw`
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const argv = process.argv.slice(2);
if (process.env.M3L_FAKE_LOG) appendFileSync(process.env.M3L_FAKE_LOG, ROLE + " " + argv.join(" ") + "\n");
const has = (f) => argv.includes(f);
const dir = resolve(argv.find((a) => !a.startsWith("--")) ?? ".");
const gw = join(dir, ".groundwork");
const read = (name) => readFileSync(join(dir, name), "utf8");
const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const VERSION = "999.0.0";
const lockPath = join(gw, "groundwork.lock.json");
const ledgerPath = join(gw, "installed-packs.json");
const hasPack = () => existsSync(join(dir, "p.txt"));
const lockOf = (base, hashes) => ({
  schemaVersion: 1,
  baseVersion: base,
  origin: "fresh",
  files: Object.keys(hashes).map((path) => ({
    path,
    source: path === "p.txt" ? "pack" : "core",
    baseSha256: hashes[path],
    status: "installed",
  })),
});
const putLock = (base, hashes) =>
  put(lockPath, JSON.stringify(lockOf(base, hashes), null, 2) + "\n");
const fileHashes = (names) =>
  Object.fromEntries(names.map((name) => [name, sha(read(name))]));
const projectFiles = () => (hasPack() ? ["a.txt", "b.txt", "p.txt"] : ["a.txt", "b.txt"]);

if (has("--help")) {
  console.log("usage: m3l-groundwork <dir>");
  if (ROLE === "candidate") console.log("  --record-update  record an applied update");
  if (ROLE === "candidate" && MODE === "pluginflag")
    console.log("  --plugin-installed  with --update, also remove the plugin's copies");
  process.exit(0);
}

if (ROLE === "release") {
  // A project's settings, which the plugin-copy check reads; no hooks.
  put(join(dir, ".claude", "settings.json"), '{"hooks":{}}\n');
  put(join(dir, "a.txt"), "v1\n");
  put(join(dir, "b.txt"), "b\n");
  const hashes = { "a.txt": sha("v1\n"), "b.txt": sha("b\n") };
  const i = argv.indexOf("--pack");
  if (i !== -1 && argv[i + 1] === "extra") {
    put(join(dir, "p.txt"), "p\n");
    hashes["p.txt"] = sha("p\n");
    put(
      ledgerPath,
      JSON.stringify(
        { schemaVersion: 1, packs: [{ name: "extra", files: [{ path: "p.txt", sha256: sha("p\n") }], dropped: [] }] },
        null,
        2,
      ) + "\n",
    );
  }
  putLock("1.0.0", hashes);
  process.exit(0);
}

if (has("--list-packs")) {
  console.log(JSON.stringify({ project: { origin: "bootstrapped" }, packs: [] }));
  process.exit(0);
}
if (has("--check-update")) {
  console.log(JSON.stringify({ files: [] }));
  process.exit(3);
}
if (has("--record-update")) {
  const hashes = fileHashes(projectFiles());
  if (MODE === "badlock") hashes["b.txt"] = "0".repeat(64);
  putLock(VERSION, hashes);
  if (MODE === "lostrecord") {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    lock.files = lock.files.filter((f) => f.path !== "b.txt");
    put(lockPath, JSON.stringify(lock, null, 2) + "\n");
  }
  if (MODE === "lostpack" && existsSync(ledgerPath)) {
    const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
    ledger.packs = ledger.packs.filter((p) => p.name !== "extra");
    put(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
  }
  rmSync(join(gw, "update"), { recursive: true, force: true });
  process.exit(0);
}
if (has("--update")) {
  if (MODE === "refuse") {
    process.stderr.write("m3l-groundwork: this project cannot be updated\n");
    process.exit(2);
  }
  if (MODE === "crash") throw new Error("boom");
  const ours = read("a.txt");
  if (MODE === "missed" || MODE === "missedadd" || ours === "v2\n") {
    console.log("already up to date (base " + VERSION + " (lock), CLI " + VERSION + ")");
    process.exit(0);
  }
  const staging = join(gw, "update");
  put(join(staging, "files", "a.txt.staged"), "v2\n");
  const nextHashes = { "a.txt": sha("v2\n"), "b.txt": sha("b\n") };
  if (hasPack()) nextHashes["p.txt"] = sha(read("p.txt"));
  put(
    join(staging, "lock-next.json"),
    JSON.stringify(lockOf(VERSION, nextHashes), null, 2) + "\n",
  );
  const lockText = readFileSync(lockPath, "utf8");
  const extra = hasPack()
    ? [
        {
          path: "p.txt",
          source: "pack",
          action: "current",
          default: "skip",
          reason: "unchanged",
          baseSha256: sha("p\n"),
          oursSha256: sha(read("p.txt")),
          theirsSha256: sha("p\n"),
          staged: {},
        },
      ]
    : [];
  const plan = {
    cliVersion: VERSION,
    targetDir: dir,
    base: {
      version: JSON.parse(lockText).baseVersion,
      source: "lock",
      lockSha256: sha(lockText),
    },
    files: [
      {
        path: "a.txt",
        source: "core",
        action: MODE === "conflict" ? "conflict" : "take",
        default: MODE === "conflict" ? "ask" : "apply",
        reason: "changed only upstream",
        baseSha256: sha("v1\n"),
        oursSha256: sha(ours),
        theirsSha256: sha("v2\n"),
        staged: { theirs: "files/a.txt.staged" },
      },
      {
        path: "b.txt",
        source: "core",
        action: "current",
        default: "skip",
        reason: "unchanged",
        baseSha256: sha("b\n"),
        oursSha256: sha(read("b.txt")),
        theirsSha256: sha("b\n"),
        staged: {},
      },
      ...extra,
    ],
    packs: hasPack() ? [{ name: "extra", outdated: false }] : [],
  };
  put(join(staging, "plan.json"), JSON.stringify(plan, null, 2) + "\n");
  process.exit(0);
}
process.stderr.write("unsupported arguments\n");
process.exit(1);
`;

const PACK_JSON = JSON.stringify({
  name: "extra",
  summary: "A fake pack with one file.",
});

function fakeCli(role: "release" | "candidate", mode: Mode): string {
  return `const ROLE = ${JSON.stringify(role)};\nconst MODE = ${JSON.stringify(mode)};\n${CLI_BODY}`;
}

/** A fake CLI tarball: the release (1.0.0) or the candidate (999.0.0). */
function cliTarball(role: "release" | "candidate", mode: Mode): Buffer {
  const version = role === "release" ? "1.0.0" : "999.0.0";
  const files: [string, string][] = [
    [
      "package/package.json",
      JSON.stringify({
        name: "@monte3l/groundwork",
        version,
        type: "module",
        bin: { "m3l-groundwork": "bin/m3l-groundwork.mjs" },
      }),
    ],
    ["package/bin/m3l-groundwork.mjs", fakeCli(role, mode)],
  ];
  // What the release installed; the runner reads it from the tarball. Both
  // roles ship the one pack, `extra`.
  files.push(
    ["package/templates/packs/extra/pack.json", PACK_JSON],
    ["package/templates/packs/extra/files/p.txt", "p\n"],
  );
  if (role === "release") {
    files.push(
      ["package/templates/core/a.txt", "v1\n"],
      ["package/templates/core/b.txt", "b\n"],
    );
  }
  if (role === "candidate") {
    files.push(
      [
        "package/data/template-history.json",
        JSON.stringify({
          schemaVersion: 1,
          versions: {
            "1.0.0": {
              core: { "a.txt": sha("v1\n"), "b.txt": sha("b\n") },
              packs: {},
            },
          },
        }),
      ],
      ["package/templates/core/a.txt", mode === "missedadd" ? "v1\n" : "v2\n"],
      ["package/templates/core/b.txt", "b\n"],
    );
    if (mode === "missedadd")
      files.push(["package/templates/core/c.txt", "c\n"]);
  }
  return makeTgz(files);
}

const NPM_SHIM = String.raw`
import { copyFileSync } from "node:fs";
import { join } from "node:path";

const a = process.argv.slice(2);
if (a[0] === "view" && a[1] === "@monte3l/groundwork" && a[2] === "versions" && a[3] === "--json") {
  if (VIEW_FAILS) {
    process.stderr.write("npm error network is down\n");
    process.exit(1);
  }
  console.log('["1.0.0"]');
} else if (a[0] === "pack" && a[1] === "@monte3l/groundwork@1.0.0") {
  const name = "monte3l-groundwork-1.0.0.tgz";
  copyFileSync(RELEASE_TARBALL, join(a[a.indexOf("--pack-destination") + 1], name));
  console.log(name);
} else {
  process.stderr.write("npm: unsupported call: " + a.join(" ") + "\n");
  process.exit(1);
}
`;

const roots: string[] = [];

interface Setup {
  root: string;
  env: Record<string, string>;
}

/** Writes both tarballs and a fake `npm`, and returns the environment to run in. */
function setup(mode: Mode, { viewFails = false } = {}): Setup {
  const root = mkdtempSync(join(tmpdir(), "m3l-replay-upgrade-"));
  roots.push(root);
  const release = join(root, "release.tgz");
  writeFileSync(release, cliTarball("release", "ok"));
  writeFileSync(join(root, "cand.tgz"), cliTarball("candidate", mode));
  const bin = join(root, "fake-bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(
    join(bin, "npm"),
    `#!/usr/bin/env node\nconst VIEW_FAILS = ${String(viewFails)};\nconst RELEASE_TARBALL = ${JSON.stringify(release)};\n${NPM_SHIM}`,
  );
  chmodSync(join(bin, "npm"), 0o755);
  return {
    root,
    env: {
      ...(process.env as Record<string, string>),
      PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`,
    },
  };
}

function replay(s: Setup, extra: string[] = ["--releases", "all"]) {
  const result = spawnSync(
    process.execPath,
    [
      replayScript,
      "--candidate",
      join(s.root, "cand.tgz"),
      "--baseline",
      "none",
      "--repos",
      "none",
      ...extra,
      "--known",
      "none",
      "--work",
      join(s.root, "work"),
    ],
    { env: s.env, encoding: "utf8", timeout: TIMEOUT },
  );
  return result;
}

function readReport(s: Setup): Report {
  return JSON.parse(
    readFileSync(join(s.root, "work", "report.json"), "utf8"),
  ) as Report;
}

const FAILING = new Set(["critical", "blocking", "high"]);

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("bin/replay.mjs upgrade replay (G3)", () => {
  it(
    "passes a candidate that upgrades a fresh 1.0.0 project cleanly",
    () => {
      const s = setup("ok");
      const result = replay(s);
      expect(result.stderr).not.toMatch(/\n\s+at /);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("PASS");
      const report = readReport(s);
      expect(report.findings.filter((f) => FAILING.has(f.severity))).toEqual(
        [],
      );
      // 1.0.0 was replayed; every other recorded release is not on npm.
      const notOnNpm = report.skipped.filter((m) => m.includes("not on npm"));
      expect(notOnNpm).toHaveLength(ownOtherReleases.length);
      expect(
        report.skipped.filter((m) => /(^|[^\d.])1\.0\.0\b/.test(m)),
      ).toEqual([]);
    },
    TIMEOUT,
  );

  it.each([
    ["refuse", "refused"],
    ["crash", "crashed"],
    ["badlock", "b.txt"],
    ["missed", "a.txt"],
    ["lostrecord", "b.txt"],
    ["missedadd", "c.txt"],
  ] as const)(
    "fails with a G3 finding when the candidate is seeded with %s",
    (mode, fragment) => {
      const s = setup(mode);
      const result = replay(s);
      expect(result.status).toBe(1);
      const g3 = readReport(s).findings.filter((f) => f.property === "G3");
      expect(g3.length).toBeGreaterThan(0);
      const hit = g3.find((f) => f.message.includes(fragment));
      expect(hit).toMatchObject({
        severity: "blocking",
        repo: "fresh@1.0.0",
      });
    },
    TIMEOUT,
  );

  it(
    "reports a pack the record step dropped on the pack project only",
    () => {
      const s = setup("lostpack");
      expect(replay(s).status).toBe(1);
      const g3 = readReport(s).findings.filter((f) => f.property === "G3");
      const hit = g3.find(
        (f) => f.repo === "fresh@1.0.0+packs" && f.message.includes("extra"),
      );
      expect(hit).toMatchObject({ severity: "blocking" });
      expect(g3.filter((f) => f.repo === "fresh@1.0.0")).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "reports a plan that asks about a project nobody edited",
    () => {
      const s = setup("conflict");
      expect(replay(s).status).toBe(1);
      const g3 = readReport(s).findings.filter((f) => f.property === "G3");
      const hit = g3.find(
        (f) => f.repo === "fresh@1.0.0" && f.message.includes("a.txt"),
      );
      expect(hit).toMatchObject({ severity: "blocking" });
      expect(hit?.message).toContain("nobody edited");
    },
    TIMEOUT,
  );

  it(
    "never passes --plugin-installed when the candidate's help does not name it",
    () => {
      const s = setup("ok");
      const log = join(s.root, "calls.log");
      const result = replay({ ...s, env: { ...s.env, M3L_FAKE_LOG: log } });
      expect(result.status).toBe(0);
      const calls = readFileSync(log, "utf8");
      expect(calls).toContain("candidate");
      expect(calls).toMatch(/--update/);
      expect(calls).not.toContain("--plugin-installed");
    },
    TIMEOUT,
  );

  it(
    "also stages with --plugin-installed when the candidate's help names it, and still passes",
    () => {
      const s = setup("pluginflag");
      const log = join(s.root, "calls.log");
      const result = replay({ ...s, env: { ...s.env, M3L_FAKE_LOG: log } });
      expect(result.status).toBe(0);
      const calls = readFileSync(log, "utf8").split("\n");
      expect(
        calls.some(
          (line) =>
            line.startsWith("candidate") &&
            line.includes("--update") &&
            line.includes("--plugin-installed"),
        ),
      ).toBe(true);
      expect(
        readReport(s).findings.filter((f) => FAILING.has(f.severity)),
      ).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "replays only the releases named by --releases",
    () => {
      const s = setup("ok");
      const result = replay(s, ["--releases", "1.0.0"]);
      expect(result.status).toBe(0);
      const report = readReport(s);
      expect(report.skipped.filter((m) => m.includes("not on npm"))).toEqual(
        [],
      );
    },
    TIMEOUT,
  );

  it(
    "exits 2 when nothing is checked (--releases none with --repos none)",
    () => {
      const s = setup("ok");
      const result = replay(s, ["--releases", "none"]);
      expect(result.status).toBe(2);
      expect(result.stderr).not.toContain("unknown option");
    },
    TIMEOUT,
  );

  it(
    "exits 2 and names a --releases version the history does not record",
    () => {
      const s = setup("ok");
      const result = replay(s, ["--releases", "9.9.9"]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("9.9.9");
    },
    TIMEOUT,
  );

  it(
    "exits 2 when npm cannot list the published versions",
    () => {
      const s = setup("ok", { viewFails: true });
      const result = replay(s);
      expect(result.status).toBe(2);
      expect(result.stderr).not.toContain("unknown option");
    },
    TIMEOUT,
  );
});
