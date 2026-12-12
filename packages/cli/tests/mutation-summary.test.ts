// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const binDir = join(repoRoot, "bin");

interface MutantOut {
  file: string;
  status?: string;
  [key: string]: unknown;
}

interface MutationSummaryModule {
  MAX_SURVIVOR_ROWS: number;
  mutantsOf: (report: unknown) => MutantOut[];
  renderMutationSummary: (
    report: unknown,
    options?: { incremental?: boolean },
  ) => string;
}

const mod = (await import(
  pathToFileURL(join(binDir, "lib", "mutation-summary.mjs")).href
)) as MutationSummaryModule;
const { MAX_SURVIVOR_ROWS, mutantsOf, renderMutationSummary } = mod;

interface FakeMutant {
  status: string;
  mutatorName?: string;
  replacement?: string;
  location?: { start: { line: number; column: number } };
}

function m(
  status: string,
  line?: number,
  column = 1,
  extra: Partial<FakeMutant> = {},
): FakeMutant {
  return {
    status,
    mutatorName: "ConditionalExpression",
    replacement: "true",
    ...(line === undefined ? {} : { location: { start: { line, column } } }),
    ...extra,
  };
}

function report(files: Record<string, FakeMutant[]>): unknown {
  return {
    files: Object.fromEntries(
      Object.entries(files).map(([k, mutants]) => [k, { mutants }]),
    ),
  };
}

/** Rows of the surviving-mutants table as [file, line, mutator, replacement]. */
function survivorRows(text: string): string[][] {
  const after = text.split("### Surviving mutants")[1] ?? "";
  return after
    .split("\n")
    .filter((l) => l.startsWith("| `"))
    .map((l) => {
      const mt = /^\| `(.*?)` \| (\S+) \| (.*?) \| `(.*)` \|$/.exec(l);
      if (mt === null) throw new Error(`unparseable row: ${l}`);
      return [mt[1] ?? "", mt[2] ?? "", mt[3] ?? "", mt[4] ?? ""];
    });
}

const NO_MUTANTS = "The report holds no mutants";

describe("renderMutationSummary: score and counts", () => {
  it("scores (Killed+Timeout) over (Killed+Timeout+Survived+NoCoverage)", () => {
    const text = renderMutationSummary(
      report({
        "a.ts": [
          m("Killed", 1),
          m("Killed", 2),
          m("Killed", 3),
          m("Timeout", 4),
          m("Survived", 5),
          m("NoCoverage", 6),
        ],
      }),
    );
    expect(text).toContain("**Score: 66.7%**");
    expect(text).toContain("| Killed | 3 |");
    expect(text).toContain("| Timed out | 1 |");
    expect(text).toContain("| Survived | 1 |");
    expect(text).toContain("| No test covers it | 1 |");
    expect(text).toContain("| Not counted (errors, ignored) | 0 |");
  });

  it("counts CompileError, RuntimeError and Ignored only under Not counted", () => {
    const withOthers = renderMutationSummary(
      report({
        "a.ts": [
          m("Killed", 1),
          m("Survived", 2),
          m("CompileError", 3),
          m("RuntimeError", 4),
          m("Ignored", 5),
        ],
      }),
    );
    expect(withOthers).toContain("**Score: 50.0%**");
    expect(withOthers).toContain("| Not counted (errors, ignored) | 3 |");
    expect(withOthers).toContain("| Killed | 1 |");
    expect(withOthers).toContain("| Survived | 1 |");
  });

  it("formats the score with one decimal and a percent sign", () => {
    const text = renderMutationSummary(
      report({ "a.ts": [m("Killed", 1), m("Survived", 2), m("Survived", 3)] }),
    );
    expect(text).toContain("**Score: 33.3%**");
    const full = renderMutationSummary(report({ "a.ts": [m("Killed", 1)] }));
    expect(full).toContain("**Score: 100.0%**");
  });

  it("shows n/a when only ignored or errored mutants exist", () => {
    const text = renderMutationSummary(
      report({ "a.ts": [m("Ignored", 1), m("CompileError", 2)] }),
    );
    expect(text).toContain("**Score: n/a**");
    expect(text).toContain("| Not counted (errors, ignored) | 2 |");
    expect(text).not.toContain(NO_MUTANTS);
  });

  it("starts with the Mutation testing heading", () => {
    const text = renderMutationSummary(report({ "a.ts": [m("Killed", 1)] }));
    expect(text.startsWith("## Mutation testing\n")).toBe(true);
  });
});

describe("renderMutationSummary: empty and malformed reports", () => {
  it.each<[string, unknown]>([
    ["null", null],
    ["undefined", undefined],
    ["a number", 5],
    ["an empty object", {}],
    ["files as a number", { files: 5 }],
    ["files as null", { files: null }],
    ["files as a string", { files: "x" }],
    ["no files", { files: {} }],
    ["mutants not an array", { files: { "a.ts": { mutants: "nope" } } }],
    ["file entry missing", { files: { "a.ts": null } }],
    [
      "only non-object mutants",
      { files: { "a.ts": { mutants: [null, 3, "s"] } } },
    ],
  ])("warns about no mutants and does not throw for %s", (_name, input) => {
    let text = "";
    expect(() => {
      text = renderMutationSummary(input);
    }).not.toThrow();
    expect(text).toContain("> [!WARNING]");
    expect(text).toContain(NO_MUTANTS);
    expect(text).not.toContain("**Score");
  });

  it("skips a non-object mutant but still renders the valid ones", () => {
    const text = renderMutationSummary({
      files: { "a.ts": { mutants: [null, 7, m("Killed", 1)] } },
    });
    expect(text).toContain("**Score: 100.0%**");
    expect(text).toContain("| Killed | 1 |");
  });
});

describe("renderMutationSummary: per-file rows", () => {
  it("lists one row per file in path order with its own score", () => {
    const text = renderMutationSummary(
      report({
        "z.ts": [m("Survived", 1), m("NoCoverage", 2)],
        "a.ts": [m("Killed", 1), m("Killed", 2)],
        "m.ts": [m("Killed", 1), m("Survived", 2)],
      }),
    );
    const rows = text
      .slice(text.indexOf("### By file"), text.indexOf("### Surviving"))
      .split("\n")
      .filter((l) => l.startsWith("| `"));
    expect(rows).toEqual([
      "| `a.ts` | 100.0% | 0 | 0 |",
      "| `m.ts` | 50.0% | 1 | 0 |",
      "| `z.ts` | 0.0% | 1 | 1 |",
    ]);
  });

  it("shows n/a for a file with only ignored mutants", () => {
    const text = renderMutationSummary(
      report({ "a.ts": [m("Killed", 1)], "b.ts": [m("Ignored", 1)] }),
    );
    expect(text).toContain("| `b.ts` | n/a | 0 | 0 |");
  });
});

describe("renderMutationSummary: surviving mutants", () => {
  it("sorts survivors by file, then line (numerically), then column", () => {
    const text = renderMutationSummary(
      report({
        "b.ts": [m("Survived", 1, 1, { mutatorName: "b1" })],
        "a.ts": [
          m("Survived", 10, 1, { mutatorName: "a10" }),
          m("Survived", 2, 9, { mutatorName: "a2c9" }),
          m("Survived", 2, 3, { mutatorName: "a2c3" }),
        ],
      }),
    );
    expect(survivorRows(text).map((r) => [r[0], r[1], r[2]])).toEqual([
      ["a.ts", "2", "a2c3"],
      ["a.ts", "2", "a2c9"],
      ["a.ts", "10", "a10"],
      ["b.ts", "1", "b1"],
    ]);
  });

  it("lists line, mutatorName and replacement, and only Survived mutants", () => {
    const text = renderMutationSummary(
      report({
        "a.ts": [
          m("Survived", 7, 1, {
            mutatorName: "EqualityOperator",
            replacement: "a !== b",
          }),
          m("Killed", 8),
          m("NoCoverage", 9),
          m("Timeout", 10),
        ],
      }),
    );
    expect(survivorRows(text)).toEqual([
      ["a.ts", "7", "EqualityOperator", "a !== b"],
    ]);
  });

  it("shows ? for a survivor without a location", () => {
    const text = renderMutationSummary(
      report({ "a.ts": [m("Survived", undefined)] }),
    );
    expect(survivorRows(text)[0]?.[1]).toBe("?");
  });

  it("escapes pipes, backslashes and backticks and collapses newlines", () => {
    const text = renderMutationSummary(
      report({
        "a.ts": [
          m("Survived", 1, 1, {
            mutatorName: "Mut|ator",
            replacement: "a|b\\c`d\n   e\r\n\tf",
          }),
        ],
      }),
    );
    const row = text.split("\n").find((l) => l.includes("Mut\\|ator")) ?? "";
    expect(row).toContain("Mut\\|ator");
    expect(row).toContain("`a\\|b\\\\c'd e f`");
    expect(row.split("\n")).toHaveLength(1);
  });

  it("truncates a long replacement at 80 characters with an ellipsis", () => {
    const text = renderMutationSummary(
      report({
        "a.ts": [m("Survived", 1, 1, { replacement: "x".repeat(200) })],
      }),
    );
    const replacement = survivorRows(text)[0]?.[3];
    expect(replacement).toBe(`${"x".repeat(77)}...`);
    expect(replacement).toHaveLength(80);
  });

  it("keeps a replacement of exactly 80 characters untruncated", () => {
    const text = renderMutationSummary(
      report({
        "a.ts": [m("Survived", 1, 1, { replacement: "y".repeat(80) })],
      }),
    );
    expect(survivorRows(text)[0]?.[3]).toBe("y".repeat(80));
  });

  it("prints None. when nothing survived", () => {
    const text = renderMutationSummary(
      report({ "a.ts": [m("Killed", 1), m("NoCoverage", 2)] }),
    );
    expect(text).toContain("**None.**");
    expect(survivorRows(text)).toEqual([]);
  });

  it("does not print None. when something survived", () => {
    const text = renderMutationSummary(report({ "a.ts": [m("Survived", 1)] }));
    expect(text).not.toContain("**None.**");
  });

  it("caps the table at MAX_SURVIVOR_ROWS and counts the rest", () => {
    expect(MAX_SURVIVOR_ROWS).toBe(200);
    const mutants = Array.from({ length: MAX_SURVIVOR_ROWS + 5 }, (_v, i) =>
      m("Survived", i + 1),
    );
    const text = renderMutationSummary(report({ "a.ts": mutants }));
    expect(survivorRows(text)).toHaveLength(MAX_SURVIVOR_ROWS);
    expect(text).toContain(
      "5 more surviving mutants are in the HTML report artifact.",
    );
  });

  it("omits the more line at exactly MAX_SURVIVOR_ROWS survivors", () => {
    const mutants = Array.from({ length: MAX_SURVIVOR_ROWS }, (_v, i) =>
      m("Survived", i + 1),
    );
    const text = renderMutationSummary(report({ "a.ts": mutants }));
    expect(survivorRows(text)).toHaveLength(MAX_SURVIVOR_ROWS);
    expect(text).not.toContain("more surviving mutants");
  });
});

describe("renderMutationSummary: options and style", () => {
  const sample = report({ "a.ts": [m("Killed", 1), m("Survived", 2)] });

  it("adds the incremental sentence only with incremental: true", () => {
    expect(renderMutationSummary(sample, { incremental: true })).toContain(
      "Incremental run:",
    );
    expect(renderMutationSummary(sample)).not.toContain("Incremental run:");
    expect(renderMutationSummary(sample, {})).not.toContain("Incremental run:");
    expect(renderMutationSummary(sample, { incremental: false })).not.toContain(
      "Incremental run:",
    );
  });

  it.each<[string, unknown]>([
    ["a full report", sample],
    ["an empty report", {}],
    ["an all-killed report", report({ "a.ts": [m("Killed", 1)] })],
  ])("has no emoji and no italic spans for %s", (_name, input) => {
    const text = renderMutationSummary(input, { incremental: true });
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    const withoutBold = text.replaceAll("**", "");
    expect(withoutBold).not.toContain("*");
    expect(withoutBold).not.toMatch(/(^|[\s(])_[^\s_][^_\n]*_(?=[\s).,]|$)/m);
  });
});

describe("mutantsOf", () => {
  it("returns files in path order, then by line, then column, keeping fields", () => {
    const out = mutantsOf(
      report({
        "b.ts": [m("Killed", 1, 1, { mutatorName: "b" })],
        "a.ts": [
          m("Survived", 5, 2, { mutatorName: "a52" }),
          m("Survived", 5, 1, { mutatorName: "a51" }),
          m("Survived", 3, 8, { mutatorName: "a38" }),
        ],
      }),
    );
    expect(out.map((x) => [x.file, x["mutatorName"]])).toEqual([
      ["a.ts", "a38"],
      ["a.ts", "a51"],
      ["a.ts", "a52"],
      ["b.ts", "b"],
    ]);
    expect(out[3]?.status).toBe("Killed");
  });

  it("sorts a mutant without a location before located ones in its file", () => {
    const out = mutantsOf(
      report({
        "a.ts": [
          m("Survived", 4, 1, { mutatorName: "loc" }),
          m("Survived", undefined, 1, { mutatorName: "none" }),
        ],
      }),
    );
    expect(out.map((x) => x["mutatorName"])).toEqual(["none", "loc"]);
  });

  it("skips non-object mutants, files without a mutants array, and bad shapes", () => {
    expect(
      mutantsOf({
        files: {
          "a.ts": { mutants: [null, 1, "x", m("Killed", 1)] },
          "b.ts": { mutants: "no" },
          "c.ts": null,
          "d.ts": {},
        },
      }).map((x) => x.file),
    ).toEqual(["a.ts"]);
    expect(mutantsOf(null)).toEqual([]);
    expect(mutantsOf(undefined)).toEqual([]);
    expect(mutantsOf({ files: null })).toEqual([]);
    expect(mutantsOf({ files: 3 })).toEqual([]);
  });
});

describe("bin/mutation-summary.mjs", () => {
  const script = join(binDir, "mutation-summary.mjs");
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "m3l-mutation-summary-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function run(args: string[], summary: string | undefined) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (summary === undefined) delete env["GITHUB_STEP_SUMMARY"];
    else env["GITHUB_STEP_SUMMARY"] = summary;
    return spawnSync(process.execPath, [script, ...args], {
      cwd: repoRoot,
      env,
      encoding: "utf8",
    });
  }

  async function writeReport(content: string): Promise<string> {
    const path = join(dir, "mutation.json");
    await writeFile(path, content);
    return path;
  }

  const good = JSON.stringify(
    report({ "a.ts": [m("Killed", 1), m("Survived", 2)] }),
  );

  it("appends to GITHUB_STEP_SUMMARY and prints nothing when it is set", async () => {
    const path = await writeReport(good);
    const summary = join(dir, "summary.md");
    await writeFile(summary, "existing\n");
    const r = run([path], summary);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    const written = await readFile(summary, "utf8");
    expect(written.startsWith("existing\n")).toBe(true);
    expect(written).toContain("**Score: 50.0%**");
    expect(written).not.toContain("Incremental run:");
  });

  it("prints to stdout when GITHUB_STEP_SUMMARY is empty", async () => {
    const path = await writeReport(good);
    const r = run([path], "");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("## Mutation testing");
    expect(r.stdout).toContain("**Score: 50.0%**");
  });

  it("prints to stdout when GITHUB_STEP_SUMMARY is unset", async () => {
    const path = await writeReport(good);
    const r = run([path], undefined);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("**Score: 50.0%**");
  });

  it("passes --incremental through, before or after the path", async () => {
    const path = await writeReport(good);
    expect(run([path, "--incremental"], "").stdout).toContain(
      "Incremental run:",
    );
    expect(run(["--incremental", path], "").stdout).toContain(
      "Incremental run:",
    );
    expect(run([path], "").stdout).not.toContain("Incremental run:");
  });

  it("exits 0 with a warning for a missing report", () => {
    const missing = join(dir, "nope.json");
    const r = run([missing], "");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("> [!WARNING]");
    expect(r.stdout).toContain("could not be read");
    expect(r.stdout).toContain(missing);
    expect(r.stdout).toContain("ENOENT");
  });

  it("exits 0 with a warning for a report that is not valid JSON", async () => {
    const path = await writeReport("{ not json");
    const r = run([path], "");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("> [!WARNING]");
    expect(r.stdout).toContain("could not be read");
    expect(r.stdout).toContain("SyntaxError");
  });

  it("exits 0 with a no-path warning when given no arguments", () => {
    const r = run([], "");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("> [!WARNING]");
    expect(r.stdout).toContain("No report path was given");
  });

  it("writes the warning to GITHUB_STEP_SUMMARY, not stdout, when it is set", async () => {
    const summary = join(dir, "summary.md");
    const r = run([join(dir, "nope.json")], summary);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(await readFile(summary, "utf8")).toContain("could not be read");
  });
});
