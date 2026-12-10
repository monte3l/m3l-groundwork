// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Template-contract tests for the `devcontainer` pack: the invariants that
 * keep mise.toml, mise.lock, devcontainer.json, its lock file and the
 * Dockerfile in step with each other and with the baseline (`packageManager`,
 * `.node-version`), plus its one setup step, which appends two Dependabot
 * entries to the baseline's `.github/dependabot.yml` (a pack never edits YAML,
 * and there is no YAML parser here, so the result is checked by line).
 * `templates/**` is excluded from vitest discovery, so files are read by path.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { loadPack } from "../../src/packs.js";
import { stripJsoncNoise } from "../../src/jsonc.js";

const here = dirname(fileURLToPath(import.meta.url));
const templatesDir = join(here, "..", "..", "..", "..", "templates");
const corePath = (...parts: string[]): string =>
  join(templatesDir, "core", ...parts);
const filesDir = join(templatesDir, "packs", "devcontainer", "files");
const dcDir = join(filesDir, ".devcontainer");

const MISE_FEATURE = "ghcr.io/devcontainers-extra/features/mise:1";
const PLATFORMS = ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64"];

const miseToml = readFileSync(join(filesDir, "mise.toml"), "utf8");
const miseLock = readFileSync(join(filesDir, "mise.lock"), "utf8");
const dockerfile = readFileSync(join(dcDir, "Dockerfile"), "utf8");

interface DevcontainerJson {
  name: string;
  build: { dockerfile: string };
  features: Record<string, Record<string, unknown>>;
  postCreateCommand: string;
  [key: string]: unknown;
}
interface DevcontainerLock {
  features: Record<string, { resolved: string; integrity: string }>;
}

const devcontainerRaw = readFileSync(join(dcDir, "devcontainer.json"), "utf8");
const devcontainer = JSON.parse(
  stripJsoncNoise(devcontainerRaw),
) as DevcontainerJson;
const lock = JSON.parse(
  readFileSync(join(dcDir, "devcontainer-lock.json"), "utf8"),
) as DevcontainerLock;

function toolVersion(tool: string): string | undefined {
  return new RegExp(`^${tool}\\s*=\\s*"([^"]+)"`, "mu").exec(miseToml)?.[1];
}

describe("devcontainer pack: mise.toml", () => {
  it("pins pnpm to the baseline's packageManager version", () => {
    const pkg = JSON.parse(readFileSync(corePath("package.json"), "utf8")) as {
      packageManager: string;
    };
    expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/u);
    expect(toolVersion("pnpm")).toBe(pkg.packageManager.replace("pnpm@", ""));
  });

  it("pins node to an exact x.y.z on the major in .node-version", () => {
    const major = readFileSync(corePath(".node-version"), "utf8").trim();
    const node = toolVersion("node");
    expect(node).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(node?.split(".")[0]).toBe(major);
  });
});

describe("devcontainer pack: mise.lock", () => {
  it.each(["node", "pnpm"])(
    "lists exactly the %s version mise.toml names",
    (tool) => {
      const versions = [
        ...miseLock.matchAll(
          new RegExp(
            `^\\[\\[tools\\.${tool}\\]\\]\\nversion = "([^"]+)"`,
            "gmu",
          ),
        ),
      ].map((m) => m[1]);
      expect(versions).toEqual([toolVersion(tool)]);
    },
  );

  it("locks nothing but node and pnpm", () => {
    const tools = [...miseLock.matchAll(/^\[\[tools\.([^\]]+)\]\]$/gmu)].map(
      (m) => m[1],
    );
    expect(tools).toEqual(["node", "pnpm"]);
  });

  it.each(["node", "pnpm"])(
    "gives %s a sha256 checksum on each of the four platforms",
    (tool) => {
      const sections = [
        ...miseLock.matchAll(
          new RegExp(
            `^\\[tools\\.${tool}\\."platforms\\.([^"]+)"\\]\\n(?:(?!\\[).*\\n?)*`,
            "gmu",
          ),
        ),
      ];
      expect(sections.map((m) => m[1]).sort()).toEqual([...PLATFORMS].sort());
      for (const section of sections) {
        expect(section[0]).toMatch(/^checksum = "sha256:[0-9a-f]{64}"$/mu);
      }
    },
  );
});

describe("devcontainer pack: devcontainer.json", () => {
  it("names the container with the project-name token and builds the sibling Dockerfile", () => {
    expect(devcontainer.name).toBe("__PROJECT_NAME__");
    expect(devcontainer.build.dockerfile).toBe("Dockerfile");
  });

  it("carries only the mise feature, with no node or pnpm feature or option", () => {
    expect(Object.keys(devcontainer.features)).toEqual([MISE_FEATURE]);
    expect(devcontainerRaw).not.toMatch(/features\/(node|pnpm)/iu);
    expect(Object.keys(devcontainer.features[MISE_FEATURE] ?? {})).toEqual([
      "version",
    ]);
  });

  it("pins the mise feature's version to min_version in mise.toml", () => {
    const minVersion = /^min_version\s*=\s*"([^"]+)"/mu.exec(miseToml)?.[1];
    expect(minVersion).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(devcontainer.features[MISE_FEATURE]?.["version"]).toBe(minVersion);
  });

  it("installs the locked tools after the container is created", () => {
    expect(devcontainer.postCreateCommand).toContain("mise install --locked");
  });
});

describe("devcontainer pack: devcontainer-lock.json", () => {
  it("has a digest-pinned entry for every feature in devcontainer.json", () => {
    expect(Object.keys(lock.features).sort()).toEqual(
      Object.keys(devcontainer.features).sort(),
    );
    for (const entry of Object.values(lock.features)) {
      expect(entry.resolved).toMatch(/@sha256:[0-9a-f]{64}$/u);
      expect(entry.integrity).toMatch(/^sha256:[0-9a-f]{64}$/u);
    }
  });
});

describe("devcontainer pack: Dockerfile", () => {
  it("has exactly one FROM, pinned by digest", () => {
    const froms = dockerfile.match(/^FROM\s.*$/gmu) ?? [];
    expect(froms).toHaveLength(1);
    expect(froms[0]).toMatch(/@sha256:[0-9a-f]{64}(\s|$)/u);
  });

  it("installs no node or pnpm of its own", () => {
    const instructions = dockerfile
      .split("\n")
      .filter((line) => !/^\s*#/u.test(line))
      .join("\n");
    expect(instructions).not.toMatch(/\b(node|nodejs|npm|pnpm|corepack)\b/iu);
  });
});

describe("devcontainer pack: manifest", () => {
  const { manifest } = loadPack("devcontainer");

  it("is fresh-mode only, with a zero budget and nothing wired", () => {
    expect(manifest.modes).toEqual(["fresh"]);
    expect(manifest.budget).toEqual({
      agents: 0,
      skills: 0,
      hooks: 0,
      workflows: 0,
      scripts: 0,
    });
    expect(manifest.wiring.settings).toEqual({});
    expect(manifest.wiring.verifySteps).toEqual([]);
  });

  it("declares one single-line setup step", () => {
    expect(manifest.setupSteps).toHaveLength(1);
    expect(manifest.setupSteps?.[0]).not.toMatch(/[\r\n]/u);
  });

  describe("the setup step run against the baseline's dependabot.yml", () => {
    let dir: string;
    let result: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "m3l-devcontainer-dependabot-"));
      mkdirSync(join(dir, ".github"));
      copyFileSync(
        corePath(".github", "dependabot.yml"),
        join(dir, ".github", "dependabot.yml"),
      );
      execFileSync("sh", ["-c", manifest.setupSteps?.[0] ?? "false"], {
        cwd: dir,
      });
      result = readFileSync(join(dir, ".github", "dependabot.yml"), "utf8");
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("keeps the original file as a prefix, with its github-actions entry", () => {
      const original = readFileSync(
        corePath(".github", "dependabot.yml"),
        "utf8",
      );
      expect(result.startsWith(original)).toBe(true);
      expect(result).toMatch(/^ {2}- package-ecosystem: "github-actions"$/mu);
    });

    it("appends exactly the devcontainers (/) and docker (/.devcontainer) entries", () => {
      const ecosystems = [
        ...result.matchAll(/^ {2}- package-ecosystem: "([^"]+)"$/gmu),
      ].map((m) => m[1]);
      expect(ecosystems).toEqual(["github-actions", "devcontainers", "docker"]);
      expect(result).toMatch(
        /^ {2}- package-ecosystem: "devcontainers"\n {4}directory: "\/"$/mu,
      );
      expect(result).toMatch(
        /^ {2}- package-ecosystem: "docker"\n {4}directory: "\/\.devcontainer"$/mu,
      );
    });
  });
});
