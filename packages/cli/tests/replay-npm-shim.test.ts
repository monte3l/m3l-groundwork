// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchBase } from "../src/fetch-base.js";
import { makeTgz } from "./tarball-fixture.js";

const binDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "bin",
);

interface NpmShim {
  binDir: string;
  env(
    base: Record<string, string | undefined>,
  ): Record<string, string | undefined>;
}

interface ReplayNpmShimLib {
  writeNpmShim(options: {
    dir: string;
    packageName: string;
    version: string;
    tarball: string;
    path?: string;
  }): NpmShim;
}

const lib = (await import(
  pathToFileURL(join(binDir, "lib", "replay-npm-shim.mjs")).href
)) as ReplayNpmShimLib;

const PACKAGE = "@monte3l/groundwork";
const VERSION = "99.0.0";
const CORE_BODY = "# candidate core file\n";
const UNREACHABLE = "http://127.0.0.1:9/";
const TIMEOUT = 60_000;

const roots: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "m3l-npm-shim-"));
  roots.push(dir);
  return dir;
}

/** Writes the candidate tarball and a shim for it; returns both. */
function makeShim(path?: string): { shim: NpmShim; root: string } {
  const root = tempDir();
  const tarball = join(root, "candidate.tgz");
  writeFileSync(
    tarball,
    makeTgz([
      [
        "package/package.json",
        JSON.stringify({ name: PACKAGE, version: VERSION }),
      ],
      ["package/templates/core/CLAUDE.md", CORE_BODY],
    ]),
  );
  const shim = lib.writeNpmShim({
    dir: join(root, "shim"),
    packageName: PACKAGE,
    version: VERSION,
    tarball,
    ...(path === undefined ? {} : { path }),
  });
  return { shim, root };
}

function offlineEnv(): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    npm_config_registry: UNREACHABLE,
    npm_config_fetch_retries: "0",
  };
}

beforeEach(() => {
  vi.stubEnv("npm_config_registry", UNREACHABLE);
  vi.stubEnv("npm_config_fetch_retries", "0");
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("replay npm shim", () => {
  it(
    "serves the candidate tarball to fetchBase for the unpublished version",
    () => {
      const { shim } = makeShim();
      vi.stubEnv(
        "PATH",
        `${shim.binDir}${delimiter}${process.env["PATH"] ?? ""}`,
      );
      const base = fetchBase({ version: VERSION });
      const bytes = base.core.get("CLAUDE.md");
      expect(bytes).toBeDefined();
      expect(Buffer.from(bytes ?? new Uint8Array()).toString("utf8")).toBe(
        CORE_BODY,
      );
    },
    TIMEOUT,
  );

  it(
    "fetchBase fails for the unpublished version when the shim is not on PATH",
    () => {
      makeShim();
      expect(() => fetchBase({ version: VERSION })).toThrow(
        /could not fetch @monte3l\/groundwork@99\.0\.0/,
      );
    },
    TIMEOUT,
  );

  it(
    "passes `npm --version` through to the real npm",
    () => {
      const { shim } = makeShim();
      const viaShim = spawnSync(join(shim.binDir, "npm"), ["--version"], {
        encoding: "utf8",
        env: offlineEnv(),
      });
      const real = spawnSync("npm", ["--version"], {
        encoding: "utf8",
        env: offlineEnv(),
      });
      expect(real.status).toBe(0);
      expect(viaShim.status).toBe(0);
      expect(viaShim.stdout).toBe(real.stdout);
    },
    TIMEOUT,
  );

  it(
    "does not serve another version of the package (passes through and fails offline)",
    () => {
      const { shim, root } = makeShim();
      const dest = join(root, "dest");
      mkdirSync(dest);
      const result = spawnSync(
        join(shim.binDir, "npm"),
        ["pack", `${PACKAGE}@1.0.0`, "--pack-destination", dest, "--json"],
        { encoding: "utf8", env: offlineEnv(), cwd: root },
      );
      expect(result.status).not.toBe(0);
      expect(readdirSync(dest)).toEqual([]);
    },
    TIMEOUT,
  );

  it("env prefixes PATH with the shim directory without mutating base", () => {
    const { shim } = makeShim();
    const base: Record<string, string | undefined> = {
      PATH: "/usr/bin",
      HOME: "/h",
    };
    const env = shim.env(base);
    expect(env["PATH"]).toBe(`${shim.binDir}${delimiter}/usr/bin`);
    expect(env["HOME"]).toBe("/h");
    expect(base).toEqual({ PATH: "/usr/bin", HOME: "/h" });
    expect(env).not.toBe(base);
  });

  it("throws naming npm when the path holds no npm", () => {
    const root = tempDir();
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(() =>
      lib.writeNpmShim({
        dir: join(root, "shim"),
        packageName: PACKAGE,
        version: VERSION,
        tarball: join(root, "candidate.tgz"),
        path: empty,
      }),
    ).toThrow(/no npm found/);
  });
});
