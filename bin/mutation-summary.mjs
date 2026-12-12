#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Writes the nightly mutation run's job summary from StrykerJS's JSON report
 * (`bin/lib/mutation-summary.mjs` renders it).
 *
 *   node bin/mutation-summary.mjs <mutation.json> [--incremental]
 *
 * Appends to `GITHUB_STEP_SUMMARY` when it is set, else prints to stdout.
 * Report only: a missing or unreadable report is said in the summary and
 * exits 0, so this step can never fail the workflow.
 */
import { appendFileSync, readFileSync } from "node:fs";
import process from "node:process";
import { renderMutationSummary } from "./lib/mutation-summary.mjs";

const args = process.argv.slice(2);
const path = args.find((a) => !a.startsWith("--"));
const incremental = args.includes("--incremental");

let text;
if (path === undefined) {
  text =
    "## Mutation testing\n\n> [!WARNING]\n> No report path was given, so there is no score.\n";
} else {
  try {
    text = renderMutationSummary(JSON.parse(readFileSync(path, "utf8")), {
      incremental,
    });
  } catch (error) {
    const code = error?.code ?? error?.name ?? "error";
    text = `## Mutation testing\n\n> [!WARNING]\n> The report at \`${path}\` could not be read (${code}), so there is no score. Check the run's log.\n`;
  }
}

const target = process.env.GITHUB_STEP_SUMMARY;
if (target) appendFileSync(target, `${text}\n`);
else process.stdout.write(`${text}\n`);
