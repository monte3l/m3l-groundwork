// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Contract of bin/install-hooks.mjs (the `prepare` script) and its emitted
 * twin in templates/core: install the lefthook git hooks only when the
 * installed ones are missing or outdated, so a read-only `.git/hooks` does not
 * break `pnpm install` when the hooks are already right.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chmodIneffective } from "../chmod-ineffective.js";

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);
const rootScript = join(repoRoot, "bin", "install-hooks.mjs");
const twinScript = join(
  repoRoot,
  "templates",
  "core",
  "bin",
  "install-hooks.mjs",
);
const targets = [
  { name: "root", script: rootScript },
  { name: "twin", script: twinScript },
];
const lefthookBin = createRequire(import.meta.url).resolve(
  "lefthook/bin/index.js",
);

const CONFIG =
  "assert_lefthook_installed: true\n" +
  "pre-commit:\n  commands:\n    check:\n      run: echo pre-commit\n" +
  "commit-msg:\n  commands:\n    msg:\n      run: echo {1}\n";
const HOOKS = ["pre-commit", "commit-msg"];
const posixOnly = process.platform === "win32";

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  tmp: string;
}

function sh(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): string {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr}`);
  }
  return r.stdout.trim();
}

const mode = (p: string): number => statSync(p).mode & 0o111;

describe.each(targets)("install-hooks ($name)", ({ script }) => {
  let sandbox: string;
  let repo: string;
  let env: NodeJS.ProcessEnv;
  let runs = 0;
  const restore: string[] = [];

  const hooksDir = (cwd = repo): string =>
    resolve(cwd, sh("git", ["rev-parse", "--git-path", "hooks"], cwd, env));
  const hook = (name: string, cwd = repo): string => join(hooksDir(cwd), name);
  const checksum = (): string =>
    join(repo, ".git", "info", "lefthook.checksum");

  function run(cwd = repo, extra: NodeJS.ProcessEnv = {}): Run {
    const tmp = join(sandbox, "tmp", `run-${String(++runs)}`);
    mkdirSync(tmp, { recursive: true });
    const r = spawnSync(process.execPath, [script], {
      cwd,
      encoding: "utf8",
      env: { ...env, ...extra, TMPDIR: tmp, TEMP: tmp, TMP: tmp },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, tmp };
  }

  /** Install with the real lefthook, independent of the script under test. */
  function realInstall(cwd = repo): void {
    sh(process.execPath, [lefthookBin, "install"], cwd, env);
  }

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), "install-hooks-"));
    const gitConfig = join(sandbox, "gitconfig");
    writeFileSync(gitConfig, "");
    env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) {
      Reflect.deleteProperty(env, k);
    }
    repo = join(sandbox, "repo");
    mkdirSync(repo);
    sh("git", ["init", "-q"], repo, env);
    writeFileSync(join(repo, "lefthook.yml"), CONFIG);
  });

  afterEach(() => {
    for (const p of restore.splice(0)) chmodSync(p, 0o755);
    rmSync(sandbox, { recursive: true, force: true });
  });

  it("installs every hook into a fresh repository", () => {
    const r = run();
    expect(r.status).toBe(0);
    for (const name of HOOKS) {
      expect(readFileSync(hook(name), "utf8")).toContain("lefthook");
      if (!posixOnly) expect(mode(hook(name))).not.toBe(0);
    }
  });

  it("does nothing when the hooks are current", () => {
    realInstall();
    expect(existsSync(checksum())).toBe(true);
    rmSync(checksum());
    const before = HOOKS.map((n) => statSync(hook(n)));
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("already current");
    expect(existsSync(checksum())).toBe(false);
    HOOKS.forEach((n, i) => {
      const after = statSync(hook(n));
      expect([after.ino, after.mtimeMs]).toEqual([
        before[i]?.ino,
        before[i]?.mtimeMs,
      ]);
    });
  });

  it("reinstalls a deleted hook although the checksum file remains", () => {
    realInstall();
    rmSync(hook("commit-msg"));
    expect(existsSync(checksum())).toBe(true);
    expect(run().status).toBe(0);
    expect(readFileSync(hook("commit-msg"), "utf8")).toContain("lefthook");
  });

  it("replaces a hook whose content was altered", () => {
    realInstall();
    const good = readFileSync(hook("pre-commit"), "utf8");
    writeFileSync(hook("pre-commit"), `${good}\necho tampered\n`);
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("already current");
    expect(readFileSync(hook("pre-commit"), "utf8")).toBe(good);
  });

  it.skipIf(posixOnly)("restores a lost executable bit", () => {
    realInstall();
    chmodSync(hook("pre-commit"), 0o644);
    expect(run().status).toBe(0);
    expect(mode(hook("pre-commit"))).not.toBe(0);
  });

  it("installs a hook the config gained", () => {
    realInstall();
    writeFileSync(
      join(repo, "lefthook.yml"),
      `${CONFIG}pre-push:\n  commands:\n    p:\n      run: echo pre-push\n`,
    );
    expect(run().status).toBe(0);
    expect(readFileSync(hook("pre-push"), "utf8")).toContain("lefthook");
  });

  it("treats a binary path from another clone as current", () => {
    realInstall();
    for (const n of HOOKS) {
      const text = readFileSync(hook(n), "utf8");
      // Only the prefix before the FIRST /node_modules/ on a line changes.
      const moved = text.replace(
        /^(\s*(?:elif )?)\/.*?(?=\/node_modules\/)/gm,
        "$1/another/clone",
      );
      expect(moved).not.toBe(text);
      expect(moved).toContain("/another/clone/node_modules/");
      const tail = (s: string): string[] =>
        s
          .split("\n")
          .map((l) => l.slice(Math.max(0, l.indexOf("/node_modules/"))));
      expect(tail(moved)).toEqual(tail(text));
      writeFileSync(hook(n), moved);
    }
    const before = HOOKS.map((n) => readFileSync(hook(n), "utf8"));
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("already current");
    expect(HOOKS.map((n) => readFileSync(hook(n), "utf8"))).toEqual(before);
  });

  it("reinstalls when the binary path is from another lefthook version", () => {
    realInstall();
    const good = readFileSync(hook("pre-commit"), "utf8");
    for (const n of HOOKS) {
      const text = readFileSync(hook(n), "utf8");
      const other = /@\d+\.\d+\.\d+/.test(text)
        ? text.replaceAll(/@\d+\.\d+\.\d+/g, "@0.0.1")
        : text.replaceAll("/node_modules/", "/node_modules/zz-other-lefthook/");
      expect(other).not.toBe(text);
      writeFileSync(hook(n), other);
    }
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("already current");
    expect(readFileSync(hook("pre-commit"), "utf8")).toBe(good);
  });

  describe("linked worktree", () => {
    let wt: string;
    beforeEach(() => {
      sh("git", ["add", "lefthook.yml"], repo, env);
      sh(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@example.com",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "-q",
          "-m",
          "init",
        ],
        repo,
        env,
      );
      wt = join(sandbox, "wt");
      sh("git", ["worktree", "add", "-q", wt], repo, env);
      realInstall();
    });

    it("reads the main clone's hooks and finds them current", () => {
      const r = run(wt);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("already current");
    });

    it("restores a missing hook in the main clone's hooks folder", () => {
      rmSync(hook("pre-commit", repo));
      expect(run(wt).status).toBe(0);
      expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(true);
    });
  });

  describe("read-only hooks folder", () => {
    it.skipIf(chmodIneffective)("fails when a hook is missing", () => {
      realInstall();
      rmSync(hook("pre-commit"));
      restore.push(hooksDir());
      chmodSync(hooksDir(), 0o555);
      const r = run();
      expect(r.stderr).not.toContain("Cannot find module");
      expect(r.status).not.toBe(0);
      expect(r.stdout).not.toContain("already current");
    });

    it.skipIf(chmodIneffective)("succeeds when the hooks are current", () => {
      realInstall();
      restore.push(hooksDir());
      chmodSync(hooksDir(), 0o555);
      const r = run();
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("already current");
    });
  });

  it("refuses, like lefthook, when a global core.hooksPath is set", () => {
    const custom = join(repo, "custom-hooks");
    mkdirSync(custom);
    const globalConfig = join(sandbox, "gitconfig-hookspath");
    writeFileSync(globalConfig, `[core]\n\thooksPath = ${custom}\n`);
    const r = run(repo, { GIT_CONFIG_GLOBAL: globalConfig });
    expect(r.stderr).not.toContain("Cannot find module");
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("already current");
    expect(readdirSync(custom)).toEqual([]);
  });

  it("exits non-zero for a broken lefthook.yml", () => {
    writeFileSync(join(repo, "lefthook.yml"), "pre-commit: [unclosed\n  : :\n");
    const r = run();
    expect(r.stderr).not.toContain("Cannot find module");
    expect(r.status).not.toBe(0);
  });

  it("leaves its temporary folder empty after a current run", () => {
    realInstall();
    const r = run();
    expect(r.stdout).toContain("already current");
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("leaves its temporary folder empty after an installing run", () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(existsSync(hook("pre-commit"))).toBe(true);
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  describe("inside a git hook (GIT_DIR set)", () => {
    const inHook = (): NodeJS.ProcessEnv => ({
      GIT_DIR: join(repo, ".git"),
      GIT_WORK_TREE: repo,
    });

    it("still detects an outdated hook", () => {
      realInstall();
      const good = readFileSync(hook("pre-commit"), "utf8");
      writeFileSync(hook("pre-commit"), "#!/bin/sh\nexit 0\n");
      expect(run(repo, inHook()).status).toBe(0);
      expect(readFileSync(hook("pre-commit"), "utf8")).toBe(good);
    });

    it("does not touch the repository config when hooks are current", () => {
      realInstall();
      const cfg = join(repo, ".git", "config");
      const before = readFileSync(cfg, "utf8");
      const r = run(repo, inHook());
      expect(r.stdout).toContain("already current");
      expect(readFileSync(cfg, "utf8")).toBe(before);
    });
  });
});

describe("install-hooks wiring", () => {
  it.each(["package.json", join("templates", "core", "package.json")])(
    "%s runs the script as prepare",
    (file) => {
      const pkg = JSON.parse(readFileSync(join(repoRoot, file), "utf8")) as {
        scripts: Record<string, string>;
      };
      expect(pkg.scripts["prepare"]).toBe("node bin/install-hooks.mjs");
    },
  );

  it("keeps the twins identical apart from the root's SPDX lines", () => {
    const root = readFileSync(rootScript, "utf8").split("\n");
    const twin = readFileSync(twinScript, "utf8").split("\n");
    expect(root[1]).toMatch(/^\/\/ SPDX-FileCopyrightText:/);
    expect(root[2]).toMatch(/^\/\/ SPDX-License-Identifier:/);
    expect(root[3]).toBe("");
    expect([...root.slice(0, 1), ...root.slice(4)]).toEqual(twin);
  });
});
