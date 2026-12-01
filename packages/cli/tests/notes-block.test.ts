// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { notesBlock } from "../src/update-common.js";
import type { GroupableNote } from "../src/report-notes.js";

const OPTS = { fetchBase: true, baseVersion: "1.0.0" } as const;
const PLAIN = { columns: 100, isTTY: false } as const;

/** The entry lines (after the blank line and title). */
function entries(lines: string[]): string[] {
  return lines.slice(2);
}

describe("notesBlock escaping", () => {
  it("escapes control characters and newlines in a plain note", () => {
    const lines = notesBlock(["a\u001b[31mb\rc\nd"], {
      ...OPTS,
      stream: PLAIN,
    });
    expect(entries(lines)).toHaveLength(1);
    const joined = lines.join("\n");
    expect(joined).not.toContain("\u001b");
    expect(joined).not.toContain("\r");
    expect(lines).toHaveLength(3);
  });

  it("cannot forge a second entry with a newline in a plain note", () => {
    const lines = notesBlock(["real\n  ! forged"], {
      ...OPTS,
      stream: PLAIN,
    });
    expect(entries(lines)).toHaveLength(1);
    expect(entries(lines)[0]).toContain("\\n");
  });

  it("escapes a lone GroupableNote's text", () => {
    const note: GroupableNote = {
      kind: "unreadable-file",
      subject: "a",
      text: "x\u001b[2Jy\n  ! forged",
    };
    const lines = notesBlock([note], { ...OPTS, stream: PLAIN });
    expect(entries(lines)).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("\u001b");
  });

  it("escapes subjects in a merged entry", () => {
    const notes: GroupableNote[] = ["a\u001bX", "b\r\n  ! forged"].map((s) => ({
      kind: "unreadable-file",
      subject: s,
      text: "t",
    }));
    const lines = notesBlock(notes, { ...OPTS, stream: { columns: 120 } });
    expect(
      entries(lines).every((l) => l.startsWith("  ! ") || l.startsWith("    ")),
    ).toBe(true);
    expect(entries(lines).filter((l) => l.startsWith("  ! "))).toHaveLength(1);
    const joined = lines.join("\n");
    expect(joined).not.toContain("\u001b");
    expect(joined).not.toContain("\r");
  });
});

describe("notesBlock stream option", () => {
  const long = Array.from({ length: 40 }, () => "word").join(" ");

  it("wraps to the injected stream's columns", () => {
    const narrow = notesBlock([long], { ...OPTS, stream: { columns: 60 } });
    const wide = notesBlock([long], { ...OPTS, stream: { columns: 120 } });
    expect(Math.max(...narrow.map((l) => l.length))).toBeLessThanOrEqual(60);
    expect(Math.max(...wide.map((l) => l.length))).toBeLessThanOrEqual(120);
    expect(Math.max(...wide.map((l) => l.length))).toBeGreaterThan(60);
    expect(narrow.length).toBeGreaterThan(wide.length);
  });

  it("falls back to 80 columns when the stream reports none", () => {
    const lines = notesBlock([long], { ...OPTS, stream: {} });
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(80);
    expect(Math.max(...lines.map((l) => l.length))).toBeGreaterThan(60);
  });

  it("leaves the marker unpainted when the stream is not a TTY", () => {
    const lines = notesBlock(["x"], { ...OPTS, stream: { isTTY: false } });
    expect(lines).toEqual(["", "Notes", "  ! x"]);
  });

  it("returns no lines for no notes", () => {
    expect(notesBlock([], { ...OPTS, stream: PLAIN })).toEqual([]);
  });
});

describe("notesBlock verbose", () => {
  const many: GroupableNote[] = Array.from({ length: 8 }, (_, i) => ({
    kind: "base-hash-only",
    subject: `src/f${String(i + 1)}.ts`,
    text: `src/f${String(i + 1)}.ts hash only`,
  }));

  it("caps merged subjects at five by default and with verbose: false", () => {
    for (const extra of [{}, { verbose: false }]) {
      const text = notesBlock(many, { ...OPTS, ...extra, stream: PLAIN })
        .join("\n")
        .replaceAll(/\n {4}/g, " ");
      expect(text).toContain("(+3 more)");
      expect(text).not.toContain("src/f6.ts");
    }
  });

  it("names every subject and prints no '(+N more)' with verbose: true", () => {
    const text = notesBlock(many, { ...OPTS, verbose: true, stream: PLAIN })
      .join("\n")
      .replaceAll(/\n {4}/g, " ");
    expect(text).not.toContain("more)");
    for (let i = 1; i <= 8; i++) expect(text).toContain(`src/f${String(i)}.ts`);
  });
});
