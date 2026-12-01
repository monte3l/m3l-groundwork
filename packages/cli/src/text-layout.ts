// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Plain-text layout for terminal output: the width to lay out to, greedy
 * word wrapping and aligned tables whose last column wraps. Pure: nothing
 * here writes or reads anything but its arguments.
 */

/** The width used when the stream reports none (not a terminal). */
const DEFAULT_WIDTH = 80;
/** The narrowest width {@link outputWidth} returns. */
const MIN_WIDTH = 60;
/** The widest width {@link outputWidth} returns, so lines stay readable on a wide terminal. */
const MAX_WIDTH = 120;
/** The narrowest a table's wrapped last column gets, however narrow the width. */
const MIN_LAST_COLUMN = 20;
/** The gap between two table columns. */
const COLUMN_GAP = "  ";

/**
 * The width to lay output out to: `stream.columns` when it is a finite
 * integer (a terminal), clamped to 60..120; otherwise 80 (a pipe or a file
 * reports no columns).
 *
 * @example
 * ```ts
 * import process from "node:process";
 * import { outputWidth } from "./text-layout.js";
 *
 * const width = outputWidth(process.stdout); // 80 when piped
 * ```
 */
export function outputWidth(stream: { readonly columns?: unknown }): number {
  const columns = stream.columns;
  if (typeof columns !== "number" || !Number.isInteger(columns)) {
    return DEFAULT_WIDTH;
  }
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, columns));
}

// A width of 0 or less would never shrink a hard-split word (an endless
// loop), and NaN would slip through `Math.max` into every comparison.
function assertPositiveIntegerWidth(width: number): void {
  if (!Number.isInteger(width) || width < 1) {
    throw new RangeError(
      `text layout width must be a positive integer, got ${String(width)}`,
    );
  }
}

/**
 * `text` broken greedily on single spaces into lines of at most `width`
 * characters; a word longer than `width` is hard-split. Always at least one
 * line (`[""]` for empty text). `width` must be a positive integer.
 *
 * @throws `RangeError` when `width` is not a positive integer (0, negative,
 * fractional, `NaN` or infinite).
 *
 * @example
 * ```ts
 * import { wrap } from "./text-layout.js";
 *
 * wrap("aaa bbb ccc", 7); // ["aaa bbb", "ccc"]
 * wrap("abcdefghij", 4); // ["abcd", "efgh", "ij"]
 * ```
 */
export function wrap(text: string, width: number): string[] {
  assertPositiveIntegerWidth(width);
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    let rest = word;
    // Hard-split a word that cannot fit on a line of its own.
    while (rest.length > width) {
      if (line !== "") {
        lines.push(line);
        line = "";
      }
      lines.push(rest.slice(0, width));
      rest = rest.slice(width);
    }
    if (line === "") {
      line = rest;
    } else if (line.length + 1 + rest.length <= width) {
      line = `${line} ${rest}`;
    } else {
      lines.push(line);
      line = rest;
    }
  }
  lines.push(line);
  return lines;
}

/** The characters a POSIX shell reads literally: a word of only these needs no quotes. */
const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * `text` as one POSIX shell word, for a command the user is meant to paste:
 * as is when it is non-empty and every character is in
 * `[A-Za-z0-9_@%+=:,./-]`, otherwise single-quoted with each `'` written as
 * `'\''` (the empty string becomes `''`), so a pasted command cannot expand
 * or run anything in it. Quoting is all it does: a caller printing to a
 * terminal escapes control characters first.
 *
 * @example
 * ```ts
 * import { shellQuote } from "./text-layout.js";
 *
 * shellQuote("/work/my-app"); // "/work/my-app"
 * shellQuote("/work/it's"); // "'/work/it'\\''s'"
 * ```
 */
export function shellQuote(text: string): string {
  if (SHELL_SAFE.test(text)) return text;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * An aligned table: every column but the last padded to its widest cell
 * (header included) plus two spaces, and the last column wrapped with
 * {@link wrap} to what is left of `width` (never under 20 characters), its
 * continuation lines indented to that column. A row with fewer cells than
 * `header` has empty trailing cells. No line has trailing whitespace.
 * Returns the header line and, per row, its lines.
 *
 * @throws `RangeError` when `width` is not a positive integer (0, negative,
 * fractional, `NaN` or infinite).
 *
 * @example
 * ```ts
 * import { formatTable } from "./text-layout.js";
 *
 * const table = formatTable(["PACK", "SUMMARY"], [["quality", "File-size gate"]], 80);
 * console.log([table.header, ...table.rows.flat()].join("\n"));
 * ```
 */
export function formatTable(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  width: number,
): { header: string; rows: string[][] } {
  assertPositiveIntegerWidth(width);
  const leading = header.slice(0, -1);
  const widths = leading.map((title, index) =>
    Math.max(title.length, ...rows.map((row) => (row[index] ?? "").length)),
  );
  const offset = widths.reduce(
    (sum, columnWidth) => sum + columnWidth + COLUMN_GAP.length,
    0,
  );
  const lastWidth = Math.max(MIN_LAST_COLUMN, width - offset);
  const lineOf = (cells: readonly string[], last: string): string =>
    [
      ...widths.map((columnWidth, index) =>
        (cells[index] ?? "").padEnd(columnWidth),
      ),
      last,
    ]
      .join(COLUMN_GAP)
      .trimEnd();
  const indent = " ".repeat(offset);
  return {
    header: lineOf(leading, header.at(-1) ?? ""),
    rows: rows.map((row) => {
      const [first = "", ...continued] = wrap(
        row[leading.length] ?? "",
        lastWidth,
      );
      return [
        lineOf(row, first),
        ...continued.map((line) => `${indent}${line}`.trimEnd()),
      ];
    }),
  };
}
