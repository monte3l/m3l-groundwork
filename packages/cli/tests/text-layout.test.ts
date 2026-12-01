// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { describe, expect, expectTypeOf, it } from "vitest";
import {
  formatTable,
  outputWidth,
  shellQuote,
  wrap,
} from "../src/text-layout.js";

describe("outputWidth", () => {
  it.each([
    [100, 100],
    [60, 60],
    [120, 120],
    [59, 60],
    [10, 60],
    [0, 60],
    [-5, 60],
    [121, 120],
    [500, 120],
  ])("clamps a stream of %i columns to %i", (columns, expected) => {
    expect(outputWidth({ columns })).toBe(expected);
  });

  it.each([
    ["no columns property", {}],
    ["undefined columns", { columns: undefined }],
    ["NaN", { columns: Number.NaN }],
    ["Infinity", { columns: Number.POSITIVE_INFINITY }],
    ["a fractional value", { columns: 90.5 }],
  ])("falls back to 80 for %s", (_label, stream) => {
    expect(outputWidth(stream)).toBe(80);
  });
});

describe("wrap", () => {
  it("gives a single empty line for empty text", () => {
    expect(wrap("", 20)).toEqual([""]);
  });

  it("keeps text that fits on one line", () => {
    expect(wrap("aaa bbb", 7)).toEqual(["aaa bbb"]);
  });

  it("breaks greedily on single spaces", () => {
    expect(wrap("aaa bbb ccc", 7)).toEqual(["aaa bbb", "ccc"]);
    expect(wrap("aa bb cc dd ee", 8)).toEqual(["aa bb cc", "dd ee"]);
  });

  it("hard-splits a word longer than the width", () => {
    expect(wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });

  it("hard-splits a long word among others, keeping every other line within the width", () => {
    expect(wrap("hi abcdefghij yo", 5)).toEqual(["hi", "abcde", "fghij", "yo"]);
  });

  it("never exceeds the width for ordinary words and never returns an empty array", () => {
    const text =
      "Quality gates: lint, format, typecheck and test steps wired into the verify runner";
    for (const width of [10, 20, 33, 60]) {
      const lines = wrap(text, width);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(width);
      expect(lines.join(" ")).toBe(text);
    }
  });

  it("returns a string array", () => {
    expectTypeOf(wrap("a", 5)).toEqualTypeOf<string[]>();
  });
});

describe("formatTable", () => {
  const header = ["PACK", "MODES", "SUMMARY"];

  it("pads every column to its widest cell, header included, with two spaces between columns", () => {
    const table = formatTable(
      header,
      [
        ["a", "fresh", "short"],
        ["longname", "fresh, adopt", "x"],
      ],
      80,
    );
    expect(table.header).toBe(
      `${"PACK".padEnd(8)}  ${"MODES".padEnd(12)}  SUMMARY`,
    );
    expect(table.rows).toEqual([
      [`${"a".padEnd(8)}  ${"fresh".padEnd(12)}  short`],
      [`${"longname".padEnd(8)}  ${"fresh, adopt".padEnd(12)}  x`],
    ]);
  });

  it("widens a column to a header wider than every cell", () => {
    const table = formatTable(["LONGHEADER", "S"], [["a", "b"]], 80);
    expect(table.header).toBe("LONGHEADER  S");
    expect(table.rows).toEqual([[`${"a".padEnd(10)}  b`]]);
  });

  it("wraps the last column and pads continuation lines to that column's offset", () => {
    const summary =
      "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron";
    const table = formatTable(header, [["p", "fresh", summary]], 60);
    const offset = "PACK".length + 2 + "fresh".length + 2;
    const [row] = table.rows;
    expect(row).toBeDefined();
    const lines = row ?? [];
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]).toBe(
      `${"p".padEnd(4)}  ${"fresh".padEnd(5)}  ${lines[0]?.slice(offset)}`,
    );
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(60);
    for (const line of lines.slice(1)) {
      expect(line.startsWith(" ".repeat(offset))).toBe(true);
      expect(line[offset]).not.toBe(" ");
    }
    expect(lines.map((line) => line.slice(offset)).join(" ")).toBe(summary);
  });

  it("gives the last column at least 20 characters however narrow the width", () => {
    const summary = "alpha beta gamma delta epsilon zeta eta theta iota kappa";
    const table = formatTable(
      ["NAME", "STATUS", "SUMMARY"],
      [["a-long-pack-name", "not installed", summary]],
      30,
    );
    const offset = "a-long-pack-name".length + 2 + "not installed".length + 2;
    const lines = table.rows[0] ?? [];
    for (const line of lines) {
      expect(line.slice(offset).length).toBeLessThanOrEqual(20);
    }
    expect(lines.map((line) => line.slice(offset)).join(" ")).toBe(summary);
    expect(lines.length).toBeGreaterThan(2);
  });

  it("returns one line per row when nothing wraps", () => {
    const table = formatTable(header, [["a", "fresh", "x"]], 80);
    expect(table.rows).toEqual([[expect.any(String)]]);
  });

  it("leaves no trailing whitespace on the header or any row line", () => {
    const table = formatTable(
      header,
      [
        [
          "a",
          "fresh",
          "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda",
        ],
        ["b", "fresh, adopt", ""],
      ],
      60,
    );
    for (const line of [table.header, ...table.rows.flat()]) {
      expect(line).toBe(line.trimEnd());
    }
  });

  it("treats a row with fewer cells than the header as having empty trailing cells", () => {
    const table = formatTable(header, [["only"], ["a", "fresh", "x"]], 80);
    expect(table.rows[0]).toEqual(["only"]);
    expect(table.rows[1]).toEqual([
      `${"a".padEnd(4)}  ${"fresh".padEnd(5)}  x`,
    ]);
  });

  it("returns no rows for no input rows", () => {
    expect(formatTable(header, [], 80)).toEqual({
      header: "PACK  MODES  SUMMARY",
      rows: [],
    });
  });

  it("returns the documented shape", () => {
    expectTypeOf(formatTable(header, [], 80)).toEqualTypeOf<{
      header: string;
      rows: string[][];
    }>();
  });
});

describe("a width that is not a positive integer", () => {
  const BAD = [0, -1, Number.NaN, 1.5, Number.POSITIVE_INFINITY];

  it.each(BAD)(
    "wrap throws a RangeError naming the width %s",
    { timeout: 2000 },
    (width) => {
      expect(() => wrap("aaa bbb", width)).toThrow(RangeError);
      expect(() => wrap("aaa bbb", width)).toThrow(String(width));
    },
  );

  it.each(BAD)(
    "formatTable throws a RangeError naming the width %s",
    { timeout: 2000 },
    (width) => {
      const rows = [["a", "b"]];
      expect(() => formatTable(["A", "B"], rows, width)).toThrow(RangeError);
      expect(() => formatTable(["A", "B"], rows, width)).toThrow(String(width));
    },
  );

  it.each([1, 20, 80])("wrap still works at width %i", (width) => {
    expect(wrap("ab", width).join("")).toBe("ab");
  });

  it.each([20, 80])("formatTable still works at width %i", (width) => {
    expect(formatTable(["A", "B"], [["a", "b"]], width).rows).toHaveLength(1);
  });
});

describe("shellQuote", () => {
  it.each([
    ["/tmp/proj", "/tmp/proj"],
    ["./a_b-c.d", "./a_b-c.d"],
    ["@scope/pkg+1=2:3,4%5", "@scope/pkg+1=2:3,4%5"],
  ])("leaves the safe word %j unchanged", (word, expected) => {
    expect(shellQuote(word)).toBe(expected);
  });

  it.each([
    ["my project", "'my project'"],
    ["it's", "'it'\\''s'"],
    ["$(x)", "'$(x)'"],
    ["a;b", "'a;b'"],
    ["a b'c d", "'a b'\\''c d'"],
    ["", "''"],
  ])("single-quotes %j as %j", (word, expected) => {
    expect(shellQuote(word)).toBe(expected);
  });
});
