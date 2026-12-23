// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Proves the *published* artifact works, which nothing else here does: every
 * other test runs the CLI from the source checkout, where the data trees sit
 * three directories up. This one packs the CLI exactly as a release would,
 * unpacks the tarball into a directory outside the repository, and runs it
 * from there -- the only layout in which a broken asset path, a `files`
 * entry that matches nothing, or a stripped dotfile can show up.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { emitTemplate } from "../src/emit.js";

const here = dirname(fileURLToPath(import.meta.url));
const cliDir = join(here, "..");
const checkoutBin = join(cliDir, "bin", "m3l-groundwork.mjs");

/** Every file under `dir` (relative paths), skipping git internals. */
function listFiles(dir: string, root: string = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git") return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, root) : [relative(root, full)];
  });
}

describe("published tarball end-to-end", () => {
  let scratch: string;
  let installedBin: string;
  let packedTarball: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "m3l-pack-e2e-"));
    // `pnpm pack` runs prepack (vendors templates/ and the plugin payload in)
    // and postpack (removes them) -- the same lifecycle a release goes through.
    // It needs `pnpm build` to have run, like every other e2e test here.
    execFileSync("pnpm", ["pack", "--pack-destination", scratch], {
      cwd: cliDir,
      stdio: "pipe",
    });
    const tarball = readdirSync(scratch).find((name) => name.endsWith(".tgz"));
    if (tarball === undefined) {
      throw new Error("pnpm pack produced no tarball");
    }
    packedTarball = join(scratch, tarball);
    const extracted = join(scratch, "extracted");
    execFileSync("mkdir", ["-p", extracted]);
    execFileSync("tar", ["xzf", join(scratch, tarball), "-C", extracted]);
    installedBin = join(extracted, "package", "bin", "m3l-groundwork.mjs");
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it("is parsed by the release tarball reader, which returns the packed name and version", async () => {
    const reader = (await import(
      pathToFileURL(
        join(cliDir, "..", "..", "bin", "lib", "read-tarball-manifest.mjs"),
      ).href
    )) as {
      readTarballManifest: (buf: Buffer) => { name: string; version: string };
      readTarballReadme: (
        buf: Buffer,
      ) => { filename: string; content: string } | undefined;
    };
    const bytes = readFileSync(packedTarball);
    const packed = JSON.parse(
      readFileSync(
        join(scratch, "extracted", "package", "package.json"),
        "utf8",
      ),
    ) as { name: string; version: string };

    const manifest = reader.readTarballManifest(bytes);
    expect(manifest.name).toBe(packed.name);
    expect(manifest.version).toBe(packed.version);
    expect(reader.readTarballReadme(bytes)?.filename).toMatch(/^readme/i);
  });

  it("removes its vendored copies from the checkout once packing finishes", () => {
    expect(existsSync(join(cliDir, "templates"))).toBe(false);
    expect(existsSync(join(cliDir, "plugin"))).toBe(false);
    expect(existsSync(join(cliDir, "LICENSE"))).toBe(false);
  });

  it("ships the repo's own LICENSE file inside the tarball", () => {
    const shippedLicense = join(scratch, "extracted", "package", "LICENSE");
    expect(existsSync(shippedLicense)).toBe(true);

    const rootLicense = join(cliDir, "..", "..", "LICENSE");
    expect(readFileSync(shippedLicense, "utf8")).toBe(
      readFileSync(rootLicense, "utf8"),
    );
  });

  it("ships the built term.js and palette.js runtime modules inside the tarball", () => {
    expect(
      existsSync(join(scratch, "extracted", "package", "dist", "term.js")),
    ).toBe(true);
    expect(
      existsSync(join(scratch, "extracted", "package", "dist", "palette.js")),
    ).toBe(true);
  });

  it("never vendors this repo's own design/ directory into the tarball", () => {
    expect(existsSync(join(scratch, "extracted", "package", "design"))).toBe(
      false,
    );
  });

  it("lists both packs from the vendored templates/packs", () => {
    const output = execFileSync("node", [installedBin, "--list-packs"], {
      encoding: "utf8",
    });

    expect(output).toMatch(/^PACK +MODES +SUMMARY$/m);
    expect(output).toMatch(/^harness-extras +fresh, adopt +\S/m);
    expect(output).toMatch(/^statusline +fresh, adopt +\S/m);
    expect(output).toMatch(/^github +fresh, adopt +\S/m);
    expect(output).toMatch(/^claude-github +fresh, adopt +\S/m);
    expect(output).toMatch(/^licensing +fresh +\S/m);
    expect(output).not.toContain("(modes:");
  });

  it("ships the template history data inside the tarball", () => {
    const shipped = join(
      scratch,
      "extracted",
      "package",
      "data",
      "template-history.json",
    );
    expect(existsSync(shipped)).toBe(true);
    const parsed = JSON.parse(readFileSync(shipped, "utf8")) as {
      schemaVersion: number;
      versions: Record<string, unknown>;
    };
    expect(parsed.schemaVersion).toBe(1);
    expect(Object.keys(parsed.versions)).toContain("1.5.0");
  });

  it("finds the shipped history from the packed CLI: --list-packs marks an outdated ledger pack outdated", () => {
    const project = join(scratch, "outdated-project");
    emitTemplate(join(cliDir, "..", "..", "templates", "core"), project, {
      PROJECT_NAME: "pack-e2e",
      YEAR: "2026",
    });
    mkdirSync(join(project, ".groundwork"), { recursive: true });
    writeFileSync(
      join(project, ".groundwork", "installed-packs.json"),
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

    const output = execFileSync(
      "node",
      [installedBin, "--list-packs", project],
      { encoding: "utf8" },
    );

    expect(output).toMatch(/^statusline +outdated +\S/m);
    expect(output).toContain(
      "  installed by CLI 0.0.1; this CLI ships a different copy (see --check-update)",
    );
    // The history file loaded: no note says it could not be read.
    expect(output).not.toMatch(/template-history/);
  });

  it("ships the publishing pack's lockfile escaped, because npm strips package-lock.json at any depth", () => {
    const releaseDir = join(
      scratch,
      "extracted",
      "package",
      "templates",
      "packs",
      "publishing",
      "files",
      "tools",
      "release",
    );
    expect(existsSync(join(releaseDir, "_package-lock.json"))).toBe(true);
    expect(existsSync(join(releaseDir, "package-lock.json"))).toBe(false);
  });

  it("emits exactly what the source checkout emits, dotfiles included", () => {
    const fromTarball = join(scratch, "from-tarball");
    const fromCheckout = join(scratch, "from-checkout");
    const args = [
      "--name",
      "pack-e2e",
      "--skip-install",
      "--pack",
      "github",
      "--pack",
      "claude-github",
      "--pack",
      "harness-extras",
      "--pack",
      "statusline",
      "--pack",
      "publishing",
      "--pack",
      "licensing",
    ];

    execFileSync("node", [installedBin, fromTarball, ...args], {
      stdio: "pipe",
    });
    execFileSync("node", [checkoutBin, fromCheckout, ...args], {
      stdio: "pipe",
    });

    const tarballFiles = listFiles(fromTarball).sort();
    expect(tarballFiles).toEqual(listFiles(fromCheckout).sort());

    // npm strips these names from a tarball, so they travel escaped and must
    // come out with their real names -- and never with the escaped ones.
    expect(tarballFiles).toContain(".gitignore");
    expect(tarballFiles).toContain(".npmrc");
    expect(tarballFiles).not.toContain("_gitignore");
    expect(tarballFiles).not.toContain("_npmrc");
    expect(tarballFiles).toContain(
      join("tools", "release", "package-lock.json"),
    );
    expect(tarballFiles).not.toContain(
      join("tools", "release", "_package-lock.json"),
    );
    // The groundwork plugin ships /customize and the guards, so a fresh
    // project holds no copy of either.
    expect(tarballFiles).not.toContain(
      join(".claude", "skills", "customize", "SKILL.md"),
    );
    expect(tarballFiles).not.toContain(
      join(".claude", "hooks", "guard-secret-writes.mjs"),
    );
    expect(tarballFiles).toContain(
      join(".claude", "hooks", "post-edit-verify.mjs"),
    );

    // The lock's `updatedAt` and the ledger's `installedAt` are the wall
    // clock of each bootstrap; they are the ONLY fields allowed to differ.
    const stripTimestamps = (text: string): string =>
      text.replace(/"(updatedAt|installedAt)": "[^"]*"/g, '"$1": "<time>"');
    const volatile = new Set([
      join(".groundwork", "groundwork.lock.json"),
      join(".groundwork", "installed-packs.json"),
    ]);
    for (const file of tarballFiles) {
      const fromTar = readFileSync(join(fromTarball, file), "utf8");
      const fromCheck = readFileSync(join(fromCheckout, file), "utf8");
      if (volatile.has(file)) {
        expect(stripTimestamps(fromTar), file).toBe(stripTimestamps(fromCheck));
      } else {
        expect(fromTar, file).toBe(fromCheck);
      }
    }
    for (const file of volatile) {
      expect(tarballFiles).toContain(file);
    }
  });

  it("exits with status 2 (a usage error) on an unrecognized flag", () => {
    let thrown: unknown;
    try {
      execFileSync("node", [installedBin, "/tmp/does-not-matter", "--bogus"], {
        stdio: "pipe",
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeDefined();
    expect((thrown as { status: number }).status).toBe(2);
  });

  it("exits with status 1 (a runtime error, not a usage error) on a non-empty target without --force", () => {
    const nonEmpty = join(scratch, "not-empty");
    mkdirSync(nonEmpty, { recursive: true });
    writeFileSync(join(nonEmpty, "existing-file.txt"), "already here");

    let thrown: unknown;
    try {
      execFileSync("node", [installedBin, nonEmpty], { stdio: "pipe" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeDefined();
    expect((thrown as { status: number }).status).toBe(1);
  });

  it("packs a package.json with no main/types entry point and no '.' export", () => {
    const packageJson = JSON.parse(
      readFileSync(
        join(scratch, "extracted", "package", "package.json"),
        "utf8",
      ),
    ) as {
      main?: string;
      types?: string;
      exports?: Record<string, unknown>;
    };

    expect(Object.hasOwn(packageJson, "main")).toBe(false);
    expect(Object.hasOwn(packageJson, "types")).toBe(false);
    expect(packageJson.exports).toBeDefined();
    expect(Object.hasOwn(packageJson.exports ?? {}, ".")).toBe(false);
    expect(Object.hasOwn(packageJson.exports ?? {}, "./package.json")).toBe(
      true,
    );
  });

  it("adopts an existing project, comparing against the real dotfile names", () => {
    const project = join(scratch, "project");
    execFileSync(
      "node",
      [checkoutBin, project, "--name", "pack-e2e", "--skip-install"],
      { stdio: "pipe" },
    );

    execFileSync("node", [installedBin, project], { stdio: "pipe" });

    const inventory = JSON.parse(
      readFileSync(join(project, ".groundwork", "inventory.json"), "utf8"),
    ) as { conflicts: { relPath: string; status: string }[] };
    const byPath = new Map(
      inventory.conflicts.map((entry) => [entry.relPath, entry.status]),
    );

    // Compared against the project's own .gitignore -- `absent` would mean
    // the walker looked for a literal `_gitignore` instead.
    expect(byPath.get(".gitignore")).toBe("identical");
    expect(byPath.get(".npmrc")).toBe("identical");
    expect(byPath.has("_gitignore")).toBe(false);
  });

  it("stages the publishing pack's escaped lockfile under its real name from the packed CLI", () => {
    const project = join(scratch, "add-pack-project");
    execFileSync(
      "node",
      [checkoutBin, project, "--name", "pack-e2e", "--skip-install"],
      { stdio: "pipe" },
    );

    execFileSync("node", [installedBin, project, "--add-pack", "publishing"], {
      stdio: "pipe",
    });

    const releaseDir = join(
      project,
      ".groundwork",
      "add-pack",
      "publishing",
      "files",
      "tools",
      "release",
    );
    expect(existsSync(join(releaseDir, "package-lock.json.staged"))).toBe(true);
    expect(existsSync(join(releaseDir, "_package-lock.json.staged"))).toBe(
      false,
    );
    expect(
      existsSync(
        join(project, ".groundwork", "add-pack", "publishing", "plan.json"),
      ),
    ).toBe(true);
  });

  it("reports a freshly bootstrapped project as up to date from the packed CLI's --update, writing nothing", () => {
    const project = join(scratch, "update-project");
    execFileSync(
      "node",
      [checkoutBin, project, "--name", "pack-e2e", "--skip-install"],
      { stdio: "pipe" },
    );
    const stdout = execFileSync("node", [installedBin, project, "--update"], {
      encoding: "utf8",
    });
    expect(stdout).toContain("already up to date");
    expect(existsSync(join(project, ".groundwork", "update"))).toBe(false);
  });

  it("produces a byte-identical tarball across two independent clean build+pack cycles (reproducible build)", () => {
    const rootDir = join(cliDir, "..", "..");
    const cliDistDir = join(cliDir, "dist");
    const pluginDistDir = join(rootDir, "packages", "plugin", "dist");

    function cleanBuildAndPack(destDir: string): string {
      rmSync(cliDistDir, { recursive: true, force: true });
      rmSync(pluginDistDir, { recursive: true, force: true });
      execFileSync("pnpm", ["build"], { cwd: rootDir, stdio: "pipe" });
      mkdirSync(destDir, { recursive: true });
      execFileSync("pnpm", ["pack", "--pack-destination", destDir], {
        cwd: cliDir,
        stdio: "pipe",
      });
      const tarball = readdirSync(destDir).find((name) =>
        name.endsWith(".tgz"),
      );
      if (tarball === undefined) {
        throw new Error("pnpm pack produced no tarball");
      }
      return join(destDir, tarball);
    }

    const tarballA = cleanBuildAndPack(join(scratch, "repro-a"));
    const tarballB = cleanBuildAndPack(join(scratch, "repro-b"));

    const hashOf = (path: string): string =>
      createHash("sha256").update(readFileSync(path)).digest("hex");

    expect(hashOf(tarballB)).toBe(hashOf(tarballA));
  }, 300_000);
});
