import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    pool: "forks",
    // One readable block per run in the GitHub Actions job summary, in place
    // of Vitest's own totals-only one. Listing `reporters` turns the automatic
    // `github-actions` reporter off, so it is listed again with its summary
    // off to keep the pull request annotations. tools/ci/vitest-summary.mjs is
    // a verbatim org starter that the template sync keeps current: never edit
    // it here. Local runs are unaffected: it writes nothing without
    // GITHUB_STEP_SUMMARY.
    reporters: [
      "default",
      ["github-actions", { jobSummary: { enabled: false } }],
      ["./tools/ci/vitest-summary.mjs", { label: "tests" }],
    ],
    include: ["**/tests/**/*.test.ts", "**/*.test.ts"],
    exclude: [
      "**/dist/**",
      "**/node_modules/**",
      // A worktree the harness creates (see .prettierignore) is a full,
      // independent checkout under here, with its own tests/ tree --
      // without this every test in the project runs twice, once per copy.
      "**/.claude/worktrees/**",
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // No "**/index.ts" exclusion here (unlike a multi-module library
      // barrel pattern): a fresh scaffold's index.ts IS its real content,
      // so excluding it would make this gate measure nothing at all.
      exclude: ["**/*.d.ts"],
      // json emits coverage-final.json: the text table can hide files that
      // are 100% on every metric (Vitest sets `skipFull` when it detects an
      // AI coding agent), so the JSON is the authoritative per-file record
      // when investigating a suspected gap.
      reporter: ["text", "html", "json"],
      thresholds: {
        // Scaffold-appropriate starting floor. Raise these to the project's
        // own measured floor once real coverage exists (perFile means every
        // file must individually clear each threshold, not just the
        // aggregate) -- never lower a threshold to make a red gate pass.
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
        perFile: true,
      },
    },
  },
});
