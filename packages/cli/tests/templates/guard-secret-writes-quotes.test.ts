// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `guard-secret-writes.mjs` (the copy `templates/core` emits) reads a Bash
 * command a second time as the shell joins it, with quotes removed, and its
 * stderr tells a found secret apart from a command it could not read
 * (tracker: M3L-534, M3L-536). Secret-shaped fixtures are assembled at run time.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it, test } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const hook = join(
  here,
  "..",
  "..",
  "..",
  "..",
  "templates",
  "core",
  ".claude",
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

const ALNUM =
  "aZ3bY4cX5dW6eV7fU8gT9hS0iRjQkPlOmNnMoLpKqJrIsHtGuFvEwDxCyBzA1234567890";
const body = (length: number, offset: number): string =>
  ALNUM.slice(offset, offset + length);

// Variable names are assembled too: the write guard reads this file's source.
const NPM_VAR = "NPM" + "_TOKEN";
const API_VAR = "API" + "_KEY";

// A GitHub-style token and its two halves.
const ghBody = body(36, 0);
const ghToken = "ghp" + "_" + ghBody;
const ghA = "ghp" + "_" + ghBody.slice(0, 18);
const ghB = ghBody.slice(18);
// An npm token and an AWS-style id, each in two halves.
const npmBody = body(36, 5);
const npmA = "npm" + "_" + npmBody.slice(0, 20);
const npmB = npmBody.slice(20);
const awsBody = "ABCDEFGH12345678";
const awsA = "AKI" + "A" + awsBody.slice(0, 8);
const awsB = awsBody.slice(8);
const keyA = "-----BEGIN " + "PRIV";
const keyB = "ATE KEY-----";
// A mixed value with no known prefix, in two halves of 12.
const valA = body(12, 2);
const valB = body(12, 30);

const FOUND = /recognised token|assigned a literal value/;

const SPLIT_CASES: readonly (readonly [string, string])[] = [
  ["two double-quoted halves", `echo "${ghA}""${ghB}" > notes.txt`],
  ["two single-quoted halves", `echo '${ghA}''${ghB}' > notes.txt`],
  ["mixed quote styles", `echo "${ghA}"'${ghB}' > notes.txt`],
  ["empty double quotes between", `echo ${ghA}""${ghB} > notes.txt`],
  ["empty single quotes between", `echo ${ghA}''${ghB} > notes.txt`],
  ["one unquoted half", `echo ${ghA}"${ghB}" > notes.txt`],
  ["halves piped to tee", `echo "${ghA}""${ghB}" | tee notes.txt`],
  ["npm token halves", `echo "${npmA}""${npmB}" > notes.txt`],
  ["cloud key id halves", `echo "${awsA}""${awsB}" > notes.txt`],
  ["private key header halves", `echo "${keyA}""${keyB}" > notes.txt`],
];

describe("isSecretBash reads adjacent quoted parts as one word", () => {
  test.each(SPLIT_CASES)("blocks: %s", (_label, command) => {
    expect(isSecretBash(command).join("\n")).toMatch(FOUND);
  });

  it("names the variable when a quoted literal value is built from halves", () => {
    const reasons = isSecretBash(
      `echo ${NPM_VAR}="${valA}""${valB}" > notes.txt`,
    );
    expect(reasons.join("\n")).toContain(`${NPM_VAR} assigned a literal value`);
  });

  it("names the variable when its name is quoted in part", () => {
    const reasons = isSecretBash(`echo API_"KEY"=${body(24, 3)} > notes.txt`);
    expect(reasons.join("\n")).toContain(`${API_VAR} assigned a literal value`);
  });

  it("blocks a joined token inside a command that is not read-only", () => {
    const reasons = isSecretBash(
      `curl -H "X: ${ghA}""${ghB}" https://example.com`,
    );
    expect(reasons.join("\n")).toMatch(/holds a secret/);
  });

  it("names the secret too when the command is blocked for another reason", () => {
    const joined = isSecretBash(`source x.sh "${ghA}""${ghB}"`).join("\n");
    expect(joined).toMatch(/it runs text the guard does not read/);
    expect(joined).toMatch(/recognised token/);
  });

  it("says a command it cannot tokenise holds a secret", () => {
    expect(isSecretBash(`echo "${ghToken}`).join("\n")).toMatch(
      /cannot tokenise .* that holds a secret/,
    );
  });

  it("says a command it cannot tokenise names a dotenv file", () => {
    expect(isSecretBash(`echo "x > ${"." + "env"}`).join("\n")).toMatch(
      /cannot tokenise .* that names a dotenv file/,
    );
  });

  it("stays cheap on a long run of quotes", () => {
    const command = `echo ${API_VAR}=` + '"'.repeat(50_000) + "x";
    const start = performance.now();
    isSecretBash(command);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

const STILL_ALLOWED: readonly (readonly [string, string])[] = [
  [
    "a value on the next line",
    `export ${API_VAR}="$X"\ncurl https://example.com/build-v2-2024-release1`,
  ],
  [
    "an empty value before a script path",
    `${NPM_VAR}="" ./scripts/publish-dry-run-v2.sh`,
  ],
  [
    "a path after a variable",
    `${API_VAR}="$DIR"/file-v2-long-name.txt node run.js`,
  ],
  [
    "a reference to an environment variable",
    `echo '${API_VAR}: process.env.${API_VAR}_V2' > notes.txt`,
  ],
  [
    "a variable between two quoted parts",
    `${API_VAR}="abc12345$X""defgh123" node run.js`,
  ],
  ["separate quoted words", 'echo "one" "two" > notes.txt'],
  ["a read-only search", `grep "${ghA}""${ghB}" notes.txt`],
  ["halves as separate words", `echo "${ghA}" "${ghB}" > notes.txt`],
];

describe("isSecretBash leaves ordinary quoted text alone", () => {
  test.each(STILL_ALLOWED)("allows %s", (_label, command) => {
    expect(isSecretBash(command)).toEqual([]);
  });
});

describe("isSecretBash reports a whole token once", () => {
  it("names a token written whole in a single reason", () => {
    const reasons = isSecretBash(`echo ${ghToken} > notes.txt`);
    expect(reasons.filter((r) => /recognised token/.test(r))).toHaveLength(1);
  });
});

function runHook(command: string): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["CLAUDE_PLUGIN_ROOT"];
  const result = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8",
    env,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("the hook's stderr says what it found", () => {
  test.each([
    ["a whole token", `echo ${ghToken} > notes.txt`],
    ["a split token", `echo "${ghA}""${ghB}" > notes.txt`],
  ])("reports a secret for %s without printing it", (_label, command) => {
    const { status, stderr } = runHook(command);
    expect(status).toBe(2);
    expect(stderr).toContain("Blocked Bash command that holds a secret");
    expect(stderr).not.toContain("cannot rule one out");
    expect(stderr).not.toContain(ghToken);
    expect(stderr).not.toContain(ghA);
    expect(stderr).not.toContain(ghB);
  });

  test.each([
    ["source of a script", "source venv/bin/activate"],
    ["a glob copy", "cp src/*.json dist/"],
    ["a sed with an escaped slash", "sed -i 's/a\\/b/c/' x.ts"],
    ["a write to a dotenv file", `echo X=1 > ${"." + "env"}`],
  ])("says no secret was found for %s", (_label, command) => {
    const { status, stderr } = runHook(command);
    expect(status).toBe(2);
    expect(stderr).toContain("no secret was found");
    expect(stderr).toContain("cannot rule one out");
    expect(stderr).toContain("Split the command");
    expect(stderr).not.toContain("holds a secret");
    expect(stderr).not.toContain("writes a secret");
  });

  it("exits 0 with empty stderr for an allowed command", () => {
    const { status, stderr } = runHook("ls");
    expect(status).toBe(0);
    expect(stderr).toBe("");
  });
});
