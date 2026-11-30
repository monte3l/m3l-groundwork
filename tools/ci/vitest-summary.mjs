// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Vitest reporter that writes one readable block per run to the GitHub Actions
 * job summary (`GITHUB_STEP_SUMMARY`).
 *
 * Vitest's own `github-actions` reporter appends a totals-only block for every
 * Vitest process, so a job that runs `test:coverage` and `test:e2e`, and whose
 * e2e tests run `pnpm verify` in generated projects, ends up with a stack of
 * identical blocks. This reporter replaces it:
 *
 * - the top-level run writes one block, titled by its label;
 * - a nested Vitest run (any Vitest started by a test of the top-level run)
 *   never writes to the summary. A run that loads this reporter leaves a JSON
 *   fragment, which the top-level run lists under "Nested runs";
 * - a nested run that does not load this reporter writes to a throwaway file.
 *
 * It does nothing when `GITHUB_STEP_SUMMARY` is unset, so a local run and the
 * pre-push hook are untouched. The Markdown follows m3l-design (content tier):
 * a bold word beside a text glyph for every status (never colour alone, and no
 * emoji), at most one alert, bold and never italics, tables for data.
 *
 * Wire it up in `vitest.config.ts`. Setting `reporters` turns the automatic
 * `github-actions` reporter off, so it is listed again with its summary off to
 * keep the pull request annotations:
 *
 *   reporters: [
 *     "default",
 *     ["github-actions", { jobSummary: { enabled: false } }],
 *     ["./tools/ci/vitest-summary.mjs", { label: "unit + coverage" }],
 *   ],
 *
 * The label is the `label` option, else `VITEST_SUMMARY_LABEL`, else taken from
 * the config file name (`vitest.e2e.config.ts` is `e2e`), else `tests`.
 *
 * @see blueprint/README.md, "Test reports"
 */
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

const NESTED_DIR_ENV = "VITEST_SUMMARY_NESTED_DIR";
const LABEL_ENV = "VITEST_SUMMARY_LABEL";
/** GitHub caps one step summary at 1 MiB; stay well under it. */
const MAX_BYTES = 900 * 1024;
const MAX_FAILURES = 20;
const MAX_ERROR_LINES = 20;
const TOP_N = 5;
const MAX_ROWS = 50;
const METRICS = ["lines", "statements", "functions", "branches"];

/**
 * Status words and their text glyphs, one distinct shape per status
 * (m3l-design: status is never colour alone). GitHub strips the design's
 * inline SVG glyphs, so these are monochrome text characters. U+FE0E keeps
 * the warning sign from rendering as a colour emoji.
 */
export const STATUS = {
  passed: { glyph: "\u2713", word: "Passed" },
  failed: { glyph: "\u2715", word: "Failed" },
  interrupted: { glyph: "\u26A0\uFE0E", word: "Interrupted" },
  flaky: { glyph: "\u26A0\uFE0E", word: "Flaky" },
  below: { glyph: "\u26A0\uFE0E", word: "Below threshold" },
  skipped: { glyph: "\u24D8", word: "Skipped" },
  todo: { glyph: "\u24D8", word: "Todo" },
};

/** @param {keyof typeof STATUS} key */
export function status(key) {
  const { glyph, word } = STATUS[key];
  return `${glyph} **${word}**`;
}

// -- Collecting ---------------------------------------------------------------

// Built from the escape's code, not written as `\u001b` in a regex literal,
// which ESLint's no-control-regex rejects in a repository that enables it.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** @param {string} text */
function clean(text) {
  return String(text ?? "").replace(ANSI, "");
}

/**
 * The message and diff of a test's errors, cut to a screenful.
 *
 * @param {ReadonlyArray<{ message?: string, diff?: string, stack?: string }> | undefined} errors
 * @returns {{ text: string, isDiff: boolean }}
 */
function errorText(errors) {
  const parts = [];
  let isDiff = false;
  for (const error of errors ?? []) {
    let part = clean(error.message || error.stack || "Unknown error");
    if (error.diff) {
      part += `\n\n${clean(error.diff)}`;
      isDiff = true;
    }
    parts.push(part);
  }
  const lines = parts.join("\n\n").split("\n");
  if (lines.length > MAX_ERROR_LINES) {
    const rest = lines.length - MAX_ERROR_LINES;
    return {
      text: [...lines.slice(0, MAX_ERROR_LINES), `... ${rest} more lines`].join(
        "\n",
      ),
      isDiff,
    };
  }
  return { text: lines.join("\n"), isDiff };
}

/**
 * Vitest sets `test.location` only with `includeTaskLocation`, so the line of
 * a failure comes from the first stack frame in the test file instead.
 *
 * @param {ReadonlyArray<{ stacks?: ReadonlyArray<{ file?: string, line?: number }> }> | undefined} errors
 * @param {string} abs the absolute path of the test file
 */
function failureLine(errors, abs) {
  for (const error of errors ?? []) {
    const frame = error.stacks?.find((f) => f.file === abs && f.line);
    if (frame) return frame.line;
  }
  return undefined;
}

/** @param {any} summary an istanbul `CoverageSummary`, or its JSON */
function percentages(summary) {
  const json =
    typeof summary?.toJSON === "function" ? summary.toJSON() : summary;
  return Object.fromEntries(METRICS.map((m) => [m, Number(json?.[m]?.pct)]));
}

/**
 * Totals, thresholds and the files under a per-file floor, from the istanbul
 * coverage map Vitest hands to `onCoverage`. Null when there is none.
 *
 * @param {any} map
 * @param {Record<string, unknown> | undefined} thresholds
 * @param {(abs: string) => string} relative
 */
export function collectCoverage(map, thresholds, relative) {
  if (!map || typeof map.getCoverageSummary !== "function") return null;
  try {
    const floors = {};
    for (const metric of METRICS) {
      const value = thresholds?.[metric];
      // A negative threshold is a count of uncovered items, not a percentage.
      if (typeof value === "number" && value > 0) floors[metric] = value;
    }
    const perFile = thresholds?.perFile === true;
    const below = [];
    if (perFile) {
      for (const file of map.files()) {
        const pcts = percentages(map.fileCoverageFor(file).toSummary());
        const miss = METRICS.filter(
          (m) => floors[m] !== undefined && pcts[m] < floors[m],
        );
        if (miss.length > 0) below.push({ file: relative(file), pcts, miss });
      }
      const gap = (row) =>
        Math.min(...row.miss.map((m) => row.pcts[m] - floors[m]));
      below.sort((a, b) => gap(a) - gap(b));
    }
    return {
      totals: percentages(map.getCoverageSummary()),
      floors,
      perFile,
      below,
    };
  } catch {
    return null;
  }
}

/**
 * Everything the report shows, as plain JSON so a nested run can pass it to
 * the top-level one through a file.
 *
 * @param {ReadonlyArray<any>} modules `TestModule`s of the run
 * @param {ReadonlyArray<{ name?: string, message?: string, stack?: string }>} unhandled
 * @param {"passed" | "failed" | "interrupted"} reason
 * @param {{ label: string, project: string, startedAt: number, endedAt: number, coverage: any }} info
 */
export function collect(modules, unhandled, reason, info) {
  const data = {
    label: info.label,
    project: info.project,
    reason,
    startedAt: info.startedAt,
    durationMs: info.endedAt - info.startedAt,
    files: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    todo: 0,
    flaky: 0,
    failures: [],
    errors: [],
    slowTests: [],
    slowFiles: [],
    skippedTests: [],
    flakyTests: [],
    coverage: info.coverage,
    nested: [],
  };
  for (const mod of modules) {
    data.files += 1;
    const file = mod.relativeModuleId ?? mod.moduleId;
    const abs = mod.moduleId;
    data.slowFiles.push({ file, abs, ms: mod.diagnostic?.().duration ?? 0 });
    for (const error of mod.errors?.() ?? []) {
      data.errors.push({ title: file, abs, ...errorText([error]) });
    }
    for (const test of mod.children.allTests()) {
      const result = test.result();
      const diagnostic = test.diagnostic?.();
      const line = test.location?.line;
      const row = { name: test.fullName, file, abs, line };
      if (result.state === "failed") {
        data.failed += 1;
        data.failures.push({
          ...row,
          line: line ?? failureLine(result.errors, abs),
          ...errorText(result.errors),
        });
      } else if (result.state === "passed") {
        data.passed += 1;
        data.slowTests.push({ ...row, ms: diagnostic?.duration ?? 0 });
        if (diagnostic?.flaky) {
          data.flaky += 1;
          const allowed = test.options?.retry;
          data.flakyTests.push({
            ...row,
            retries: diagnostic.retryCount,
            allowed: typeof allowed === "number" ? allowed : undefined,
          });
        }
      } else if (result.state === "skipped") {
        const todo = test.options?.mode === "todo";
        if (todo) data.todo += 1;
        else data.skipped += 1;
        data.skippedTests.push({ ...row, kind: todo ? "todo" : "skipped" });
      }
    }
  }
  for (const error of unhandled) {
    data.errors.push({
      title: error.name || "Unhandled error",
      ...errorText([error]),
    });
  }
  data.slowTests.sort((a, b) => b.ms - a.ms);
  data.slowFiles.sort((a, b) => b.ms - a.ms);
  return data;
}

// -- Rendering ----------------------------------------------------------------

/**
 * A code span that is safe inside a table cell. A pipe becomes U+2223 instead
 * of being escaped with a backslash: escaping needs the backslashes in the
 * text escaped first, and a name such as `a\|b` would otherwise end its cell.
 */
function code(text) {
  return `\`${String(text).replace(/\r?\n/g, " ").replace(/`/g, "'").replace(/\|/g, "∣")}\``;
}

/** @param {number} ms */
const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;
/** @param {number} pct */
const percent = (pct) => (Number.isFinite(pct) ? `${pct.toFixed(1)} %` : "n/a");

/**
 * A table. `align` is one of "l" or "r" per column: numbers are right-aligned
 * so digits line up.
 */
function table(headers, rows, align) {
  const rule = align.map((a) => (a === "r" ? "---:" : "---"));
  const line = (cells) => `| ${cells.join(" | ")} |`;
  return [line(headers), line(rule), ...rows.map(line)].join("\n");
}

function details(title, body) {
  return `<details>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;
}

/** The longest fence that cannot be closed by the text inside it. */
function fence(text, lang) {
  const longest = Math.max(
    2,
    ...[...text.matchAll(/`+/g)].map((m) => m[0].length),
  );
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${lang}\n${text}\n${ticks}`;
}

/**
 * `file:line`, linked to the commit on GitHub when the file is inside the
 * workspace and the run knows its repository and commit.
 */
function reference(file, abs, line, env) {
  const text = line ? `${file}:${line}` : file;
  const workspace = env.GITHUB_WORKSPACE;
  const inside =
    workspace &&
    abs &&
    path.isAbsolute(abs) &&
    !path.relative(workspace, abs).startsWith("..");
  if (
    !inside ||
    !env.GITHUB_SERVER_URL ||
    !env.GITHUB_REPOSITORY ||
    !env.GITHUB_SHA
  ) {
    return code(text);
  }
  const repoPath = path
    .relative(workspace, abs)
    .split(path.sep)
    .map(encodeURIComponent)
    .join("/");
  const anchor = line ? `#L${line}` : "";
  const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/blob/${env.GITHUB_SHA}/${repoPath}${anchor}`;
  return `[${code(text)}](${url})`;
}

/**
 * The headline status. Tests that pass while a coverage floor is missed make
 * the step fail, so the headline says so instead of "Passed".
 */
function statusKey(run) {
  if (run.reason === "failed") return "failed";
  if (run.reason !== "passed") return "interrupted";
  const coverage = run.coverage;
  const missed =
    coverage &&
    (coverage.below.length > 0 ||
      METRICS.some(
        (m) =>
          coverage.floors[m] !== undefined &&
          coverage.totals[m] < coverage.floors[m],
      ));
  return missed ? "below" : "passed";
}

function coverageCells(coverage) {
  return METRICS.map((metric) => {
    const pct = coverage.totals[metric];
    const floor = coverage.floors[metric];
    if (floor !== undefined && pct < floor) {
      return `${STATUS.below.glyph} **${percent(pct)}** (floor ${percent(floor)})`;
    }
    return percent(pct);
  });
}

function statusTable(data) {
  const headers = [
    "Result",
    "Files",
    "Tests",
    "Skipped",
    "Todo",
    "Flaky",
    "Duration",
  ];
  const align = ["l", "r", "r", "r", "r", "r", "r"];
  const cells = [
    status(statusKey(data)),
    data.files,
    data.passed + data.failed,
    data.skipped,
    data.todo,
    data.flaky,
    seconds(data.durationMs),
  ];
  if (data.coverage) {
    headers.push("Lines", "Statements", "Functions", "Branches");
    align.push("r", "r", "r", "r");
    cells.push(...coverageCells(data.coverage));
  }
  return table(headers, [cells], align);
}

/** `prefix` names the project when the failures come from a nested run. */
function failureBlocks(data, env, limit, prefix = "") {
  const blocks = [];
  let shown = 0;
  const total = data.failures.length + data.errors.length;
  for (const failure of data.failures) {
    if (shown >= limit) break;
    shown += 1;
    const lang = failure.isDiff ? "diff" : "text";
    blocks.push(
      `#### ${prefix}${reference(failure.file, failure.abs, failure.line, env)} \u203A ${code(failure.name)}\n\n${fence(failure.text, lang)}`,
    );
  }
  for (const error of data.errors) {
    if (shown >= limit) break;
    shown += 1;
    const title = error.abs
      ? reference(error.title, error.abs, undefined, env)
      : code(error.title);
    blocks.push(
      `#### ${prefix}Error in ${title}\n\n${fence(error.text, "text")}`,
    );
  }
  if (total > shown)
    blocks.push(`${total - shown} more failures are in the job log.`);
  return blocks;
}

function failureSection(data, env) {
  const count = data.failures.length + data.errors.length;
  if (count === 0) return "";
  const sentences = [];
  if (data.failures.length > 0) {
    const noun = data.failures.length === 1 ? "test" : "tests";
    sentences.push(`${data.failures.length} ${noun} failed.`);
  }
  if (data.errors.length > 0) {
    const noun = data.errors.length === 1 ? "error" : "errors";
    sentences.push(`${data.errors.length} ${noun} outside a test.`);
  }
  return [
    `> [!WARNING]\n> ${sentences.join(" ")}`,
    ...failureBlocks(data, env, MAX_FAILURES),
  ].join("\n\n");
}

function detailSections(data, env) {
  const sections = [];
  const timeRows = (rows) =>
    rows
      .slice(0, TOP_N)
      .map((r) => [
        reference(r.file, r.abs, r.line, env),
        ...(r.name === undefined ? [] : [code(r.name)]),
        seconds(r.ms),
      ]);
  if (data.slowTests.length > 0) {
    const rows = data.slowTests
      .slice(0, TOP_N)
      .map((t) => [
        code(t.name),
        reference(t.file, t.abs, t.line, env),
        seconds(t.ms),
      ]);
    sections.push(
      details(
        `Slowest ${rows.length} ${rows.length === 1 ? "test" : "tests"}`,
        table(["Test", "File", "Duration"], rows, ["l", "l", "r"]),
      ),
    );
  }
  if (data.slowFiles.length > 0) {
    const rows = timeRows(data.slowFiles);
    sections.push(
      details(
        `Slowest ${rows.length} ${rows.length === 1 ? "file" : "files"}`,
        table(["File", "Duration"], rows, ["l", "r"]),
      ),
    );
  }
  if (data.skippedTests.length > 0) {
    const rows = data.skippedTests
      .slice(0, MAX_ROWS)
      .map((t) => [
        code(t.name),
        reference(t.file, t.abs, t.line, env),
        status(t.kind),
      ]);
    const more = data.skippedTests.length - rows.length;
    sections.push(
      details(
        `Skipped and todo (${data.skippedTests.length})`,
        table(["Test", "File", "Kind"], rows, ["l", "l", "l"]) +
          (more > 0 ? `\n\n${more} more are not listed.` : ""),
      ),
    );
  }
  if (data.flakyTests.length > 0) {
    const rows = data.flakyTests
      .slice(0, MAX_ROWS)
      .map((t) => [
        code(t.name),
        reference(t.file, t.abs, t.line, env),
        t.allowed === undefined
          ? `${t.retries}`
          : `${t.retries} of ${t.allowed}`,
      ]);
    sections.push(
      details(
        `${status("flaky")} (${data.flakyTests.length})`,
        "These tests passed only after a retry.\n\n" +
          table(["Test", "File", "Retries"], rows, ["l", "l", "r"]),
      ),
    );
  }
  if (data.coverage?.below.length > 0) {
    const { below, floors } = data.coverage;
    const rows = below
      .slice(0, MAX_FAILURES)
      .map((row) => [
        code(row.file),
        ...METRICS.map((m) =>
          row.miss.includes(m)
            ? `${STATUS.below.glyph} **${percent(row.pcts[m])}**`
            : percent(row.pcts[m]),
        ),
      ]);
    const floorNote = METRICS.filter((m) => floors[m] !== undefined)
      .map((m) => `${m} ${percent(floors[m])}`)
      .join(", ");
    const more = below.length - rows.length;
    sections.push(
      details(
        `${status("below")} per file (${below.length})`,
        `These files are under the per-file floor (${floorNote}).\n\n` +
          table(
            ["File", "Lines", "Statements", "Functions", "Branches"],
            rows,
            ["l", "r", "r", "r", "r"],
          ) +
          (more > 0 ? `\n\n${more} more are not listed.` : ""),
      ),
    );
  }
  if (data.nested.length > 0) {
    const rows = data.nested.map((run) => [
      status(statusKey(run)),
      code(run.project),
      run.passed + run.failed,
      seconds(run.durationMs),
    ]);
    const failed = data.nested.flatMap((run) =>
      failureBlocks(run, env, MAX_FAILURES, `${code(run.project)} › `),
    );
    sections.push(
      details(
        `Nested runs (${data.nested.length})`,
        [
          table(["Result", "Project", "Tests", "Duration"], rows, [
            "l",
            "l",
            "r",
            "r",
          ]),
          ...failed,
        ].join("\n\n"),
      ),
    );
  }
  return sections;
}

/**
 * The Markdown block for one run.
 *
 * @param {ReturnType<typeof collect>} data
 * @param {Record<string, string | undefined>} env
 */
export function render(data, env = {}) {
  const head = [`### Tests \u00B7 ${data.label}`, statusTable(data)];
  const failures = failureSection(data, env);
  if (failures) head.push(failures);
  const base = head.join("\n\n");
  const full = [base, ...detailSections(data, env)].join("\n\n");
  if (Buffer.byteLength(full) <= MAX_BYTES) return `${full}\n`;
  return `${base}\n\nThe details are left out because the report is too large. See the job log.\n`;
}

// -- The reporter -------------------------------------------------------------

function labelFor(options, ctx) {
  if (options.label) return String(options.label);
  if (process.env[LABEL_ENV]) return process.env[LABEL_ENV];
  const configFile = ctx?.config?.configFile;
  const match =
    configFile && path.basename(configFile).match(/^vitest\.(.+)\.config\./);
  return match ? match[1] : "tests";
}

function readNested(dir) {
  const runs = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      runs.push(JSON.parse(readFileSync(path.join(dir, name), "utf8")));
    } catch {
      // A half-written fragment is a nested run that died; leave it out.
    }
  }
  return runs.sort((a, b) => a.startedAt - b.startedAt);
}

export default class VitestSummaryReporter {
  constructor(options = {}) {
    this.options = options;
    this.role = undefined;
    this.coverageMap = undefined;
  }

  onInit(ctx) {
    this.ctx = ctx;
    this.startedAt = Date.now();
    this.coverageMap = undefined;
    const env = process.env;
    if (!env.GITHUB_STEP_SUMMARY) return;
    if (env[NESTED_DIR_ENV]) {
      this.role = { kind: "nested", dir: env[NESTED_DIR_ENV] };
      return;
    }
    // Top level: send every Vitest started below this process to a scratch
    // file, so nothing but this reporter writes to the real summary.
    const dir = mkdtempSync(path.join(tmpdir(), "vitest-summary-"));
    this.role = { kind: "top", dir, target: env.GITHUB_STEP_SUMMARY };
    env[NESTED_DIR_ENV] = dir;
    env.GITHUB_STEP_SUMMARY = path.join(dir, "nested-summary.md");
    process.once("exit", () => this.release());
  }

  onCoverage(coverageMap) {
    this.coverageMap = coverageMap;
  }

  onTestRunEnd(testModules, unhandledErrors, reason) {
    const role = this.role;
    if (!role) return;
    try {
      const root = this.ctx?.config?.root ?? process.cwd();
      const relative = (abs) => path.relative(root, abs) || abs;
      const data = collect(testModules, unhandledErrors, reason, {
        label: labelFor(this.options, this.ctx),
        project: path.basename(root),
        startedAt: this.startedAt,
        endedAt: Date.now(),
        coverage: collectCoverage(
          this.coverageMap,
          this.ctx?.config?.coverage?.thresholds,
          relative,
        ),
      });
      if (role.kind === "nested") {
        writeFileSync(
          path.join(role.dir, `${process.pid}-${randomUUID()}.json`),
          JSON.stringify(data),
        );
      } else {
        data.nested = readNested(role.dir);
        appendFileSync(role.target, `${render(data, process.env)}\n`);
      }
    } catch (error) {
      process.stderr.write(
        `vitest-summary: could not write the report: ${error?.message}\n`,
      );
    } finally {
      this.release();
    }
  }

  /** Top level only: give the real summary path back and drop the scratch dir. */
  release() {
    const role = this.role;
    if (role?.kind !== "top") return;
    this.role = undefined;
    process.env.GITHUB_STEP_SUMMARY = role.target;
    delete process.env[NESTED_DIR_ENV];
    rmSync(role.dir, { recursive: true, force: true });
  }
}
