// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `guard-secret-writes.mjs` (the plugin's copy in `packages/plugin/hooks`; the
 * root copy is pinned identical by `org-guard-starters.test.ts`) must block `source`, `eval`
 * and `.` only when the word is the shell builtin, in command position, and not
 * when it is a path or an argument (tracker: M3L-348).
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const hook = join(
  here,
  "..",
  "..",
  "..",
  "..",
  "packages",
  "plugin",
  "hooks",
  "guard-secret-writes.mjs",
);

let isSecretBash: (command: string) => string[];

beforeAll(async () => {
  const mod = (await import(pathToFileURL(hook).href)) as {
    isSecretBash: (command: string) => string[];
  };
  isSecretBash = mod.isSecretBash;
});

const RUNS_TEXT = /it runs text the guard does not read/;

const ALLOWED: readonly string[] = [
  "find source artifact -name '*.json' -print0 | xargs -0 -n1 jq empty",
  "find design/source -name '*.json'",
  "grep -rn source docs",
  "ls packages/source",
  "git log -- source",
  "rg eval src",
  "cat a | grep source",
  "which source",
  "if grep -q source f; then echo y; fi",
  "NODE_ENV=test pnpm vitest source",
  "timeout 5 grep source f",
  "command grep source f",
  "# the source files\nls",
  "[[ $x == source ]] && ls",
  "find . | xargs -I {} grep source {}",
];

const BLOCKED: readonly string[] = [
  "source x.sh",
  ". x.sh",
  'eval "$X"',
  "cd a && source x",
  "(source x)",
  "echo a\nsource x",
  "X=1 source x",
  "X=$(a) eval x",
  "command source x",
  "builtin eval x",
  "time -p source x",
  "! eval x",
  "if true; then source x; fi",
  "while eval x; do :; done",
  "{ source x; }",
  "f() { eval x; }",
  "function f { eval x; }",
  "if [[ -n a ]] eval x",
  "repeat 2 eval x",
  "exec -a n source x",
  "coproc N { eval x; }",
  '"source" x',
  "$B source x",
  ">f eval x",
  "> f eval x",
  ">|f eval x",
  ">&f eval x",
  "2>&1 eval x",
  "<f source x",
  "{fd}>f eval x",
  "mapfile -C eval -c 1",
  "watch eval x",
  "nohup watch eval x",
  "/usr/bin/source x",
  'for i do eval "$i"; done',
  "echo `X=1 eval x`",
  "echo `command eval x`",
  "echo ${ eval x; }",
  "if [[ -z a ]] { ls } elif eval x { ls }",
  "zpty p eval x",
  "ssh h source x",
  "`> f eval x`",
  "`ssh h source x`",
];

// Assembled at runtime so no secret-shaped literal sits in this file.
const token = "gh" + "p_" + "a1B2c3D4e5".repeat(3) + "a1B2c3";

describe("guard-secret-writes: source and eval as builtins", () => {
  it.each(ALLOWED)("allows a path argument: %j", (command) => {
    expect(isSecretBash(command)).toEqual([]);
  });

  it.each(BLOCKED)("blocks the builtin in command position: %j", (command) => {
    expect(isSecretBash(command).some((r) => RUNS_TEXT.test(r))).toBe(true);
  });

  it("starts the builtin reason with the documented text", () => {
    const [reason] = isSecretBash("source x.sh");
    expect(reason).toMatch(/^a shell -c, eval, source, \. or env -S/);
  });

  it("still blocks a dotenv write when a path is named source", () => {
    const reasons = isSecretBash("find source -name x > .env");
    expect(reasons.some((r) => /dotenv/.test(r))).toBe(true);
  });

  it("still blocks a token written to a path under source/", () => {
    expect(token).toHaveLength(40);
    const reasons = isSecretBash(`echo ${token} > source/a.txt`);
    expect(reasons.some((r) => /recognised token/.test(r))).toBe(true);
  });
});
