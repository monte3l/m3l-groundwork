#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Runs `claude plugin validate --strict --json` against the plugin in
 * `packages/plugin` (this repo ships no marketplace manifest; the central
 * `monte3l/m3l-plugins` catalog lists it) and the two copies of the
 * `subagent-rows` mod. It catches a `plugin.json` mistake
 * `check-plugin-version.mjs` doesn't check (kebab-case names, path forms,
 * unknown fields, a missing `version`/`description`/`author`), and it checks
 * that each target still provides what it ships, such as the plugin's
 * `/customize` skill, so a moved or renamed skill folder fails too.
 *
 * Without the `claude` CLI it skips with one warning, so a contributor
 * without Claude Code installed is not blocked. With
 * `M3L_REQUIRE_CLAUDE_CLI=1` a missing CLI fails instead: CI's lint lane sets
 * it after installing the CLI pinned in `tools/claude`, so the check cannot
 * pass there by skipping.
 */
import { spawnSync } from "node:child_process";
import process from "node:process";
import { parseJsonFlag, createReporter, repoRoot } from "./lib/report.mjs";

const root = repoRoot();
const reporter = createReporter(parseJsonFlag(process.argv.slice(2)));

if (spawnSync("claude", ["--version"], { stdio: "ignore" }).error) {
  if (process.env.M3L_REQUIRE_CLAUDE_CLI === "1") {
    reporter.fail(
      "claude CLI not found, and M3L_REQUIRE_CLAUDE_CLI=1 requires it -- install it from tools/claude",
    );
  } else {
    reporter.warn(
      "claude CLI not found -- skipping plugin manifest validation",
    );
  }
  reporter.finish();
  process.exit();
}

/** Each target, and the skills its validation must list as provided. */
const targets = [
  {
    label: "m3l-groundwork-customize plugin",
    path: "packages/plugin",
    skills: ["m3l-groundwork-customize:customize"],
  },
  {
    label: "subagent-rows mod (statusline pack copy)",
    path: "templates/packs/statusline/files/.claude/skills/subagent-rows",
    skills: [],
  },
  {
    label: "subagent-rows mod (root copy)",
    path: ".claude/skills/subagent-rows",
    skills: [],
  },
];

/** The validator's JSON report, or `undefined` when stdout is not one. */
function parseReport(stdout) {
  try {
    const report = JSON.parse(stdout);
    return typeof report === "object" && report !== null ? report : undefined;
  } catch {
    // Not JSON: the caller reports the raw output as the failure.
    return undefined;
  }
}

for (const { label, path, skills } of targets) {
  const result = spawnSync(
    "claude",
    ["plugin", "validate", "--strict", "--json", path],
    { cwd: root, encoding: "utf8" },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const report = parseReport(result.stdout ?? "");
  if (result.status !== 0 || report?.success !== true) {
    reporter.fail(`claude plugin validate: ${label} failed\n${output}`);
    continue;
  }
  const provided = Array.isArray(report.provides?.skills)
    ? report.provides.skills
    : [];
  const missing = skills.filter((skill) => !provided.includes(skill));
  if (missing.length > 0) {
    reporter.fail(
      `claude plugin validate: ${label} passed, but it no longer provides ${missing.join(", ")} (provides: ${provided.join(", ") || "no skills"})`,
    );
    continue;
  }
  const loads = skills.length > 0 ? `, provides ${skills.join(", ")}` : "";
  reporter.ok(`claude plugin validate: ${label} passed${loads}`);
}

reporter.finish();
