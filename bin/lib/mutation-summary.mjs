// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Turns a StrykerJS JSON report (the mutation-testing-report-schema that
 * `jsonReporter` writes) into the Markdown the nightly mutation workflow
 * appends to its job summary: the score, a row per mutated file, and every
 * surviving mutant with its file, line, mutator and replacement. Pure: the
 * caller (`bin/mutation-summary.mjs`) reads the report and writes the text.
 *
 * The score is Stryker's own: detected (killed or timed out) over detected
 * plus undetected (survived or not covered). Compile errors, runtime errors
 * and ignored mutants count in neither. Formatting follows m3l-design's
 * content rules: tables for data, bold and never italics, no emoji.
 */

/** Statuses Stryker counts as detected, and as undetected. */
const DETECTED = new Set(["Killed", "Timeout"]);
const UNDETECTED = new Set(["Survived", "NoCoverage"]);

/** At most this many surviving mutants are listed; the rest are counted. */
export const MAX_SURVIVOR_ROWS = 200;

/** Mutant counts by outcome, and the score they give (null with no valid mutant). */
function tally(mutants) {
  const counts = {
    killed: 0,
    timeout: 0,
    survived: 0,
    noCoverage: 0,
    other: 0,
  };
  for (const { status } of mutants) {
    if (status === "Killed") counts.killed += 1;
    else if (status === "Timeout") counts.timeout += 1;
    else if (status === "Survived") counts.survived += 1;
    else if (status === "NoCoverage") counts.noCoverage += 1;
    else counts.other += 1;
  }
  const detected = mutants.filter((m) => DETECTED.has(m.status)).length;
  const valid =
    detected + mutants.filter((m) => UNDETECTED.has(m.status)).length;
  return { ...counts, score: valid === 0 ? null : (100 * detected) / valid };
}

function percent(score) {
  return score === null ? "n/a" : `${score.toFixed(1)}%`;
}

/** Text safe inside a Markdown table cell, on one line, at most `max` characters. */
function cell(text, max = 80) {
  const flat = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const short = flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
  return short
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("`", "'");
}

/**
 * The report's mutants as `{ file, ...mutant }`, files in path order and
 * mutants by line, then column. Anything that is not the schema's shape is
 * skipped rather than guessed at.
 *
 * @param {unknown} report
 */
export function mutantsOf(report) {
  const files =
    report !== null && typeof report === "object" ? report.files : undefined;
  if (files === null || typeof files !== "object") return [];
  const out = [];
  for (const file of Object.keys(files).sort()) {
    const mutants = files[file]?.mutants;
    if (!Array.isArray(mutants)) continue;
    for (const m of mutants) {
      if (m === null || typeof m !== "object") continue;
      out.push({ file, ...m });
    }
  }
  const pos = (m) => [
    m.location?.start?.line ?? 0,
    m.location?.start?.column ?? 0,
  ];
  return out.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    const [al, ac] = pos(a);
    const [bl, bc] = pos(b);
    return al - bl || ac - bc;
  });
}

/**
 * The job-summary Markdown for `report`.
 *
 * @param {unknown} report the parsed `mutation.json`
 * @param {{ incremental?: boolean }} [options] whether the run reused a previous result
 * @returns {string}
 */
export function renderMutationSummary(report, options = {}) {
  const mutants = mutantsOf(report);
  const lines = ["## Mutation testing", ""];
  if (mutants.length === 0) {
    lines.push(
      "> [!WARNING]",
      "> The report holds no mutants, so there is no score. Check the run's log.",
      "",
    );
    return lines.join("\n");
  }
  const all = tally(mutants);
  lines.push(
    `**Score: ${percent(all.score)}** (killed or timed out, over every mutant that survived, was killed, timed out or had no test). Report only: nothing here fails a pull request or a release.`,
    "",
    "| Outcome | Mutants |",
    "| --- | ---: |",
    `| Killed | ${all.killed} |`,
    `| Timed out | ${all.timeout} |`,
    `| Survived | ${all.survived} |`,
    `| No test covers it | ${all.noCoverage} |`,
    `| Not counted (errors, ignored) | ${all.other} |`,
    "",
  );
  if (options.incremental === true)
    lines.push(
      "Incremental run: mutants whose code and tests did not change since the last night keep that night's result.",
      "",
    );

  const byFile = new Map();
  for (const m of mutants) {
    if (!byFile.has(m.file)) byFile.set(m.file, []);
    byFile.get(m.file).push(m);
  }
  lines.push(
    "### By file",
    "",
    "| File | Score | Survived | No test covers it |",
    "| --- | ---: | ---: | ---: |",
  );
  for (const [file, list] of byFile) {
    const t = tally(list);
    lines.push(
      `| \`${cell(file, 120)}\` | ${percent(t.score)} | ${t.survived} | ${t.noCoverage} |`,
    );
  }
  lines.push("");

  const survivors = mutants.filter((m) => m.status === "Survived");
  lines.push("### Surviving mutants", "");
  if (survivors.length === 0) {
    lines.push("**None.** Every covered mutant was detected.", "");
    return lines.join("\n");
  }
  lines.push(
    "| File | Line | Mutator | Replacement |",
    "| --- | ---: | --- | --- |",
  );
  for (const m of survivors.slice(0, MAX_SURVIVOR_ROWS)) {
    lines.push(
      `| \`${cell(m.file, 120)}\` | ${m.location?.start?.line ?? "?"} | ${cell(m.mutatorName, 40)} | \`${cell(m.replacement)}\` |`,
    );
  }
  lines.push("");
  if (survivors.length > MAX_SURVIVOR_ROWS)
    lines.push(
      `${survivors.length - MAX_SURVIVOR_ROWS} more surviving mutants are in the HTML report artifact.`,
      "",
    );
  return lines.join("\n");
}
