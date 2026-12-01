// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { describe, expect, expectTypeOf, it } from "vitest";
import {
  formatNotes,
  type GroupableNote,
  type GroupableNoteKind,
  type ReportNote,
} from "../src/report-notes.js";

const CTX = { width: 200, fetchBase: false, baseVersion: "1.6.1" } as const;

function hash(subject: string): GroupableNote {
  return {
    kind: "base-hash-only",
    subject,
    text: `${subject} has no base -- only the lock's hash is used`,
  };
}

function subjects(n: number, prefix = "f"): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}${String(i + 1)}`);
}

describe("formatNotes", () => {
  it("returns no lines for no notes", () => {
    expect(formatNotes([], CTX)).toEqual([]);
  });

  it("types ReportNote as a string or a GroupableNote", () => {
    expectTypeOf<ReportNote>().toEqualTypeOf<string | GroupableNote>();
    expectTypeOf<GroupableNoteKind>().toEqualTypeOf<
      | "base-hash-only"
      | "base-snapshot-mismatch"
      | "unreadable-file"
      | "pack-not-ledgered"
      | "pack-unclassified"
    >();
  });

  it("prints plain strings verbatim under a Notes title", () => {
    expect(formatNotes(["first thing", "second thing"], CTX)).toEqual([
      "",
      "Notes",
      "  ! first thing",
      "  ! second thing",
    ]);
  });

  it("deduplicates identical plain strings", () => {
    expect(formatNotes(["same", "other", "same"], CTX)).toEqual([
      "",
      "Notes",
      "  ! same",
      "  ! other",
    ]);
  });

  it("deduplicates groupable notes of the same kind and subject before counting", () => {
    const lines = formatNotes([hash("a.ts"), hash("a.ts")], CTX);
    expect(lines).toEqual(["", "Notes", `  ! ${hash("a.ts").text}`]);
  });

  it("prints a lone groupable note as its own text", () => {
    const note: GroupableNote = {
      kind: "unreadable-file",
      subject: "x.ts",
      text: "x.ts could not be read -- x.ts is left for review",
    };
    expect(formatNotes([note], CTX)).toEqual(["", "Notes", `  ! ${note.text}`]);
  });

  it("merges two or more distinct subjects of one kind into one entry", () => {
    const lines = formatNotes([hash("a.ts"), hash("b.ts")], {
      ...CTX,
      fetchBase: true,
    });
    expect(lines).toEqual([
      "",
      "Notes",
      "  ! 2 files have no usable saved copy of their base, so they are compared by hash only: a.ts, b.ts.",
    ]);
  });

  it("appends the --fetch-base remedy with the base version when fetchBase is false", () => {
    const lines = formatNotes([hash("a.ts"), hash("b.ts")], CTX);
    expect(lines).toEqual([
      "",
      "Notes",
      "  ! 2 files have no usable saved copy of their base, so they are compared by hash only: a.ts, b.ts. Add --fetch-base to download release 1.6.1 and merge the files it covers properly.",
    ]);
  });

  it("words the remedy generically when baseVersion is undefined", () => {
    const lines = formatNotes([hash("a.ts"), hash("b.ts")], {
      width: 200,
      fetchBase: false,
    });
    expect(lines.at(-1)).toBe(
      "  ! 2 files have no usable saved copy of their base, so they are compared by hash only: a.ts, b.ts. Add --fetch-base to download that release and merge the files it covers properly.",
    );
  });

  it("omits the remedy when --fetch-base was already passed", () => {
    const lines = formatNotes([hash("a.ts"), hash("b.ts")], {
      ...CTX,
      fetchBase: true,
    });
    expect(lines.join("\n")).not.toContain("--fetch-base");
  });

  describe("base-snapshot-mismatch", () => {
    // The kind does not exist yet in the type; build notes loosely typed.
    const mismatch = (subject: string): GroupableNote => ({
      kind: "base-snapshot-mismatch",
      subject,
      text: `.groundwork/base/${subject}.base does not match the lock's hash for ${subject} -- only the hash is used`,
    });
    const WORDING =
      "do not match the hash recorded in the lock (changed or corrupted), so they are compared by hash only";

    it("merges two or more with the exact wording and the release remedy", () => {
      expect(
        formatNotes([mismatch("a.ts"), mismatch("b.ts")], {
          ...CTX,
          width: 400,
        }),
      ).toEqual([
        "",
        "Notes",
        `  ! 2 saved base copies ${WORDING}: a.ts, b.ts. Add --fetch-base to download release 1.6.1 and merge the files it covers properly.`,
      ]);
    });

    it("words the remedy generically without a baseVersion", () => {
      expect(
        formatNotes([mismatch("a.ts"), mismatch("b.ts")], {
          width: 400,
          fetchBase: false,
        }).at(-1),
      ).toBe(
        `  ! 2 saved base copies ${WORDING}: a.ts, b.ts. Add --fetch-base to download that release and merge the files it covers properly.`,
      );
    });

    it("omits the remedy when --fetch-base was passed", () => {
      expect(
        formatNotes([mismatch("a.ts"), mismatch("b.ts")], {
          ...CTX,
          fetchBase: true,
        }).at(-1),
      ).toBe(`  ! 2 saved base copies ${WORDING}: a.ts, b.ts.`);
    });

    it("caps at five subjects with an overflow suffix", () => {
      const lines = formatNotes(
        subjects(7).map((s) => mismatch(s)),
        { ...CTX, fetchBase: true },
      );
      expect(lines.at(-1)).toBe(
        `  ! 7 saved base copies ${WORDING}: f1, f2, f3, f4, f5 (+2 more).`,
      );
    });

    it("dedups a repeated subject and prints a lone note's own text", () => {
      const lone = formatNotes([mismatch("a.ts"), mismatch("a.ts")], CTX);
      expect(lone).toEqual(["", "Notes", `  ! ${mismatch("a.ts").text}`]);
    });

    it("stays a separate entry from a base-hash-only group, in first-occurrence order", () => {
      const lines = formatNotes(
        [hash("h1"), mismatch("m1"), hash("h2"), mismatch("m2")],
        { ...CTX, fetchBase: true },
      );
      expect(lines.slice(2)).toEqual([
        "  ! 2 files have no usable saved copy of their base, so they are compared by hash only: h1, h2.",
        `  ! 2 saved base copies ${WORDING}: m1, m2.`,
      ]);
    });
  });

  it("merges unreadable-file notes with the exact wording", () => {
    const notes: GroupableNote[] = ["a", "b", "c"].map((s) => ({
      kind: "unreadable-file",
      subject: s,
      text: `${s} unreadable`,
    }));
    expect(formatNotes(notes, CTX).slice(2)).toEqual([
      "  ! 3 files could not be read and are left for review: a, b, c. --update records each file's reason in .groundwork/update/plan.json.",
    ]);
  });

  it("merges pack-not-ledgered notes with the exact wording", () => {
    const notes: GroupableNote[] = [
      "github (installed)",
      "supply-chain (partial)",
    ].map((s) => ({ kind: "pack-not-ledgered", subject: s, text: `${s} x` }));
    expect(formatNotes(notes, CTX).slice(2)).toEqual([
      "  ! 2 packs have files in the project but no entry in .groundwork/installed-packs.json, so they were not compared: github (installed), supply-chain (partial).",
    ]);
  });

  it("merges pack-unclassified notes with the exact wording", () => {
    const notes: GroupableNote[] = ["a", "b"].map((s) => ({
      kind: "pack-unclassified",
      subject: s,
      text: `${s} x`,
    }));
    expect(formatNotes(notes, CTX).slice(2)).toEqual([
      "  ! 2 packs could not be classified and were not compared: a, b.",
    ]);
  });

  it.each([
    [5, ""],
    [6, " (+1 more)"],
    [45, " (+40 more)"],
  ])("caps %i subjects at five with the right overflow suffix", (n, suffix) => {
    const lines = formatNotes(
      subjects(n).map((s) => ({
        kind: "unreadable-file" as const,
        subject: s,
        text: s,
      })),
      CTX,
    );
    expect(lines.slice(2)).toEqual([
      `  ! ${String(n)} files could not be read and are left for review: f1, f2, f3, f4, f5${suffix}. --update records each file's reason in .groundwork/update/plan.json.`,
    ]);
  });

  it("orders entries by first occurrence across plain and groupable notes", () => {
    const unreadable = (s: string): GroupableNote => ({
      kind: "unreadable-file",
      subject: s,
      text: s,
    });
    const lines = formatNotes(
      [
        "plain one",
        hash("a"),
        unreadable("u1"),
        "plain two",
        hash("b"),
        unreadable("u2"),
      ],
      { ...CTX, fetchBase: true },
    );
    expect(lines.slice(2)).toEqual([
      "  ! plain one",
      "  ! 2 files have no usable saved copy of their base, so they are compared by hash only: a, b.",
      "  ! 2 files could not be read and are left for review: u1, u2. --update records each file's reason in .groundwork/update/plan.json.",
      "  ! plain two",
    ]);
  });

  it.each([60, 120])(
    "wraps every entry to width %i with a four-space continuation",
    (width) => {
      const long = Array.from(
        { length: 60 },
        (_, i) => `word${String(i)}`,
      ).join(" ");
      const lines = formatNotes([long, hash("a"), hash("b")], {
        width,
        fetchBase: false,
        baseVersion: "1.6.1",
      });
      expect(lines.length).toBeGreaterThan(5);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(width);
      const body = lines.slice(2);
      const starts = body.filter((l) => l.startsWith("  ! "));
      expect(starts).toHaveLength(2);
      for (const line of body.filter((l) => !l.startsWith("  ! "))) {
        expect(line.startsWith("    ")).toBe(true);
        expect(line[4]).not.toBe(" ");
      }
    },
  );

  it("hard-splits an unbreakable word and keeps lines within the width", () => {
    const lines = formatNotes(["x".repeat(200)], { ...CTX, width: 60 });
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(60);
  });

  it("paints only the marker with warn and leaves the text unchanged", () => {
    const painted = formatNotes(["hello world", hash("a"), hash("b")], {
      ...CTX,
      warn: (t) => `<${t}>`,
    });
    const plain = formatNotes(["hello world", hash("a"), hash("b")], CTX);
    expect(painted.slice(0, 2)).toEqual(["", "Notes"]);
    expect(painted[2]).toBe("  <!> hello world");
    expect(painted.map((l) => l.replace("<!>", "!"))).toEqual(plain);
  });

  it("does not escape project-controlled strings (callers do)", () => {
    expect(formatNotes(["a\\nb"], CTX)).toContain("  ! a\\nb");
  });

  it.each([0, -1, 2.5, Number.NaN])(
    "throws RangeError for width %s",
    (width) => {
      expect(() => formatNotes(["x"], { ...CTX, width })).toThrowError(
        RangeError,
      );
    },
  );
});

describe("formatNotes verbose", () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    kind: "unreadable-file" as const,
    subject: `f${String(i + 1)}.ts`,
    text: `f${String(i + 1)}.ts unreadable`,
  }));

  it("keeps the five-subject cap by default", () => {
    const text = formatNotes(many, { width: 200, fetchBase: false }).join("\n");
    expect(text).toContain("(+2 more)");
    expect(text).not.toContain("f7.ts");
  });

  it("lists every subject without '(+N more)' when verbose", () => {
    const text = formatNotes(many, {
      width: 200,
      fetchBase: false,
      verbose: true,
    }).join("\n");
    expect(text).not.toContain("more)");
    expect(text).toContain("f6.ts, f7.ts");
  });
});
