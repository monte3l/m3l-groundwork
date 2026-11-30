// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Runs the org Vitest summary reporter (`tools/ci/vitest-summary.mjs`, a
 * verbatim starter from monte3l/.github) under the real Vitest this repository
 * uses, on a throwaway project: one top-level run whose test starts a second
 * Vitest, as the end-to-end tests do with `pnpm verify` in an emitted project.
 * The starter's own tests use fakes for Vitest's reported entities, so this is
 * the only check that the reporter hooks, the environment hand-off to a worker
 * and the nested fold-in work against the installed Vitest.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..", "..");
const reporter = join(root, "tools", "ci", "vitest-summary.mjs");
const vitestBin = join(root, "node_modules", "vitest", "vitest.mjs");

/** A config for a throwaway project that reports through the starter. */
function config(label: string): string {
  return `export default {
  test: {
    globals: true,
    include: ["*.test.mjs"],
    reporters: ["default", [${JSON.stringify(reporter)}, { label: ${JSON.stringify(label)} }]],
  },
};
`;
}

describe("the Vitest summary reporter under the installed Vitest", () => {
  let dir = "";
  let summary = "";
  let outer: ReturnType<typeof spawnSync>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "vitest-summary-it-"));
    summary = join(dir, "summary.md");
    mkdirSync(join(dir, "inner"));
    writeFileSync(join(dir, "vitest.config.mjs"), config("fixture"));
    writeFileSync(join(dir, "inner", "vitest.config.mjs"), config("inner"));
    writeFileSync(
      join(dir, "inner", "in.test.mjs"),
      `test("inner fails", () => { expect("a").toBe("b"); });\n`,
    );
    writeFileSync(
      join(dir, "outer.test.mjs"),
      `import { spawnSync } from "node:child_process";
test("starts a nested vitest that fails", () => {
  const r = spawnSync(process.execPath, [${JSON.stringify(vitestBin)}, "run", "--root", ${JSON.stringify(join(dir, "inner"))}], { encoding: "utf8" });
  expect(r.status).toBe(1);
});
test("a passing test", () => { expect(1 + 1).toBe(2); });
test.skip("a skipped test", () => {});
test.todo("a todo test");
`,
    );
    // This test itself runs under the reporter, which hands every child a
    // scratch summary file and marks it as nested. The fixture run is a
    // top-level run of its own, so it gets a clean environment.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GITHUB_ACTIONS: "true",
      GITHUB_STEP_SUMMARY: summary,
    };
    delete env["VITEST_SUMMARY_NESTED_DIR"];
    outer = spawnSync(process.execPath, [vitestBin, "run", "--root", dir], {
      env,
      encoding: "utf8",
    });
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("passes its tests", () => {
    expect(outer.status, String(outer.stdout)).toBe(0);
  });

  it("writes exactly one block for the top-level run", () => {
    const text = readFileSync(summary, "utf8");
    expect(text.match(/^### Tests/gm)).toHaveLength(1);
    expect(text).toMatch(/^### Tests · fixture$/m);
    expect(text).toMatch(/\| ✓ \*\*Passed\*\* \| 1 \| 2 \| 1 \| 1 \| 0 \|/);
  });

  it("names the skipped and the todo test", () => {
    const text = readFileSync(summary, "utf8");
    expect(text).toContain("`a skipped test`");
    expect(text).toContain("`a todo test`");
  });

  it("folds the nested run in, with its failure, instead of writing its own block", () => {
    const text = readFileSync(summary, "utf8");
    expect(text).toContain("<summary>Nested runs (1)</summary>");
    expect(text).toMatch(/\| ✕ \*\*Failed\*\* \| `inner` \| 1 \|/);
    expect(text).toContain("`inner` › `in.test.mjs:1` › `inner fails`");
  });
});
