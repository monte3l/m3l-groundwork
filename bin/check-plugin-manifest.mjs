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
import { PLUGIN_HOOKS } from "./sync-plugin-hooks.mjs";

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

/**
 * Each target, and the skills and hook files its validation must list as
 * provided. A hook file counts when a provided hook's command or args name it
 * under the plugin's `hooks/`, so a hooks.json that stops loading fails here.
 */
const targets = [
  {
    label: "groundwork plugin",
    path: "packages/plugin",
    skills: ["groundwork:customize"],
    hooks: PLUGIN_HOOKS,
  },
  {
    label: "subagent-rows mod (statusline pack copy)",
    path: "templates/packs/statusline/files/.claude/skills/subagent-rows",
    skills: [],
    hooks: [],
  },
  {
    label: "subagent-rows mod (root copy)",
    path: ".claude/skills/subagent-rows",
    skills: [],
    hooks: [],
  },
];

/** The hook files in `hooks` that no provided hook names. */
function missingHooks(report, hooks) {
  const provided = Array.isArray(report.provides?.hooks)
    ? report.provides.hooks
    : [];
  const text = provided.map((hook) =>
    [hook?.command, ...(Array.isArray(hook?.args) ? hook.args : [])].join(" "),
  );
  return hooks.filter(
    (name) => !text.some((line) => line.includes(`/hooks/${name}`)),
  );
}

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

for (const { label, path, skills, hooks } of targets) {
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
  const absent = missingHooks(report, hooks);
  if (absent.length > 0) {
    reporter.fail(
      `claude plugin validate: ${label} passed, but it no longer provides the hook(s) ${absent.join(", ")}`,
    );
    continue;
  }
  const names = [...skills];
  if (hooks.length > 0) names.push(`${hooks.length} hook files`);
  const loads = names.length > 0 ? `, provides ${names.join(", ")}` : "";
  reporter.ok(`claude plugin validate: ${label} passed${loads}`);
}

reporter.finish();
