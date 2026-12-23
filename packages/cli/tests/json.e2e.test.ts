// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * e2e coverage of `--json` through the built bin (needs `pnpm build`; no
 * network, no `pnpm install`): one JSON document on stdout, nothing on
 * stderr, the same exit codes as the text forms, and a usage error with an
 * empty stdout.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = join(here, "..");
const binPath = join(packageDir, "bin", "m3l-groundwork.mjs");

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[]): Run {
  const result = spawnSync(process.execPath, [binPath, ...args], {
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const runningVersion = (
  JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
    version: string;
  }
).version;
const history = JSON.parse(
  readFileSync(join(packageDir, "data", "template-history.json"), "utf8"),
) as { versions: Record<string, unknown> };
const oldest = Object.keys(history.versions)[0] as string;

/** `lefthook.yml` untouched since an older release's text; the lock records `baseVersion`. */
function installFromOlderRelease(dir: string, baseVersion: string): void {
  const lockPath = join(dir, ".groundwork", "groundwork.lock.json");
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as {
    baseVersion: string;
    files: { path: string; baseSha256: string | null }[];
  };
  const older = "older: true\n";
  writeFileSync(join(dir, ".groundwork", "base", "lefthook.yml.base"), older);
  writeFileSync(join(dir, "lefthook.yml"), older);
  for (const file of lock.files) {
    if (file.path === "lefthook.yml") {
      file.baseSha256 = createHash("sha256").update(older).digest("hex");
    }
  }
  lock.baseVersion = baseVersion;
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
}

/** The one document on stdout: it parses, and is exactly the pretty form plus a newline. */
interface Doc {
  schemaVersion: number;
  command: string;
  cliVersion: string;
  status: string;
  next: { command: string } | null;
  packs: { name: string; status: string }[];
  project: { origin: string };
  notes: string[];
  files: { path: string; action: string }[];
}

function document(stdout: string): Doc {
  const parsed = JSON.parse(stdout) as Doc;
  expect(stdout).toBe(`${JSON.stringify(parsed, null, 2)}\n`);
  return parsed;
}

/**
 * stderr holds at most the upgrade notes block and nothing else. A fresh
 * project has no guard or /customize copy, so the only note it can get is the
 * Node 22 one, which depends on the Node running the test.
 */
function expectOnlyNoticesOnStderr(stderr: string): void {
  expect(stderr).not.toContain("groundwork Claude Code plugin");
  if (stderr === "") return;
  expect(stderr.startsWith("Upgrade notes:\n")).toBe(true);
  for (const line of stderr.split("\n").filter((l) => l !== "")) {
    expect(line === "Upgrade notes:" || line.startsWith("  - ")).toBe(true);
  }
}

describe.skipIf(process.platform === "win32")("--json (built bin)", () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "json-e2e-"));
    dir = join(root, "acme");
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("--list-packs --json prints 12 packs, schemaVersion 1, empty stderr, exit 0", () => {
    const result = run(["--list-packs", "--json"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = document(result.stdout);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.command).toBe("list-packs");
    expect(parsed.cliVersion).toBe(runningVersion);
    expect(parsed.packs).toHaveLength(12);
  });

  describe("on a bootstrapped project", () => {
    beforeEach(() => {
      expect(run([dir, "--skip-install", "--pack", "quality"]).status).toBe(0);
    });

    it("--list-packs <dir> --json reports the project and every pack", () => {
      const result = run(["--list-packs", dir, "--json"]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const parsed = document(result.stdout);
      expect(parsed.project.origin).toBe("bootstrapped");
      expect(parsed.packs).toHaveLength(12);
      expect(parsed.packs.find((p) => p.name === "quality")?.status).toBe(
        "installed",
      );
      expect(parsed.notes).toEqual([]);
    });

    it("--check-update --json on an up-to-date project: exit 0, up-to-date, next null", () => {
      const result = run([dir, "--check-update", "--json"]);
      expect(result.status).toBe(0);
      expectOnlyNoticesOnStderr(result.stderr);
      const parsed = document(result.stdout);
      expect(parsed.command).toBe("check-update");
      expect(parsed.status).toBe("up-to-date");
      expect(parsed.next).toBeNull();
    });

    it("--check-update --json once the lock records an older release: exit 3, update-available, a pinned next command", () => {
      installFromOlderRelease(dir, oldest);
      const result = run([dir, "--check-update", "--json"]);
      expect(result.status).toBe(3);
      expectOnlyNoticesOnStderr(result.stderr);
      const parsed = document(result.stdout);
      expect(parsed.status).toBe("update-available");
      expect(parsed.next?.command.startsWith("npx @monte3l/groundwork@")).toBe(
        true,
      );
      expect(parsed.next?.command).toBe(
        `npx @monte3l/groundwork@${runningVersion} ${dir} --update`,
      );
      expect(parsed.files).toContainEqual(
        expect.objectContaining({ path: "lefthook.yml", action: "take" }),
      );
    });
  });

  it.each([[["--json"]], [["--json", "--update"]]])(
    "exits 2 with the error first on stderr and an empty stdout: %j",
    (args) => {
      const result = run(args.includes("--update") ? [dir, ...args] : args);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.split("\n")[0]).toBe(
        "--json only applies to --list-packs or --check-update -- add one of them, or drop --json",
      );
    },
  );
});
