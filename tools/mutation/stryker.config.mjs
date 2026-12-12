// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * StrykerJS configuration for the nightly mutation run
 * (`.github/workflows/mutation.yml`). Run it from the repository root:
 *
 *   tools/mutation/node_modules/.bin/stryker run tools/mutation/stryker.config.mjs
 *
 * It mutates only the update path's modules, where a surviving mutant is a
 * missing test of the lock, the ledger or the update plan (tracker:
 * M3L-277). It reports and never fails: `thresholds.break` is null, so the
 * score can only be read, and the workflow is not a required check.
 *
 * Incremental mode reuses the previous run's results for every mutant whose
 * code and covering tests did not change; the workflow keeps that file in
 * the Actions cache between nights.
 *
 * @type {import("@stryker-mutator/api/core").PartialStrykerOptions}
 */
export default {
  packageManager: "pnpm",
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  vitest: {
    configFile: "vitest.config.ts",
    // Run only the test files that import the mutated module.
    related: true,
  },
  coverageAnalysis: "perTest",
  mutate: [
    "packages/cli/src/update-*.ts",
    "packages/cli/src/lock.ts",
    "packages/cli/src/register-pack.ts",
    "packages/cli/src/pack-installation.ts",
  ],
  // Stryker copies the project into a sandbox; leave out what the tests
  // never read.
  ignorePatterns: [
    ".claude/worktrees",
    "tools/mutation/node_modules",
    "reports",
    "coverage",
    "_site",
  ],
  incremental: true,
  incrementalFile: "reports/mutation/stryker-incremental.json",
  reporters: ["clear-text", "progress", "html", "json"],
  htmlReporter: { fileName: "reports/mutation/mutation.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  thresholds: { high: 80, low: 60, break: null },
  // Added to timeoutFactor times each test's dry-run time. Some tests spawn
  // git, so allow for a slow process start, but a mutant that loops forever
  // should not cost a minute.
  timeoutMS: 20_000,
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
};
