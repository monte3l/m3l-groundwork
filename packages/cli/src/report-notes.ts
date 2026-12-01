// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The notes block `--check-update` and `--update` print: repeated notes of
 * one kind grouped into a single counted entry, long subject lists capped,
 * every entry wrapped under a `Notes` title. Pure: nothing here writes or
 * reads anything but its arguments.
 */
import { LEDGER_PATH } from "./pack-installation.js";
import { wrap } from "./text-layout.js";

/**
 * The kinds of note that repeat once per file or pack, and so merge into one
 * counted entry when two or more subjects share a kind.
 *
 * @example
 * ```ts
 * import type { GroupableNoteKind } from "./report-notes.js";
 *
 * const kind: GroupableNoteKind = "unreadable-file";
 * ```
 */
export type GroupableNoteKind =
  | "base-hash-only"
  | "base-snapshot-mismatch"
  | "unreadable-file"
  | "pack-not-ledgered"
  | "pack-unclassified";

/**
 * A note about one subject (a project path or a pack): `text` is the full
 * sentence printed when it is the only note of its kind, `subject` what a
 * merged entry lists.
 *
 * @example
 * ```ts
 * import type { GroupableNote } from "./report-notes.js";
 *
 * const note: GroupableNote = {
 *   kind: "unreadable-file",
 *   subject: "eslint.config.js",
 *   text: "eslint.config.js is a symlink -- left for review",
 * };
 * ```
 */
export interface GroupableNote {
  readonly kind: GroupableNoteKind;
  readonly subject: string;
  readonly text: string;
}

/**
 * A note as a report collects it: a plain sentence, or a
 * {@link GroupableNote} that may merge with others of its kind.
 *
 * @example
 * ```ts
 * import type { ReportNote } from "./report-notes.js";
 *
 * const notes: ReportNote[] = ["a tie in inference -- took the oldest"];
 * ```
 */
export type ReportNote = string | GroupableNote;

/**
 * A note's plain sentence: the string itself, or a grouped note's `text`.
 *
 * @example
 * ```ts
 * import { noteText } from "./report-notes.js";
 *
 * noteText({ kind: "unreadable-file", subject: "a.ts", text: "a.ts unreadable" }); // "a.ts unreadable"
 * ```
 */
export function noteText(note: ReportNote): string {
  return typeof note === "string" ? note : note.text;
}

/**
 * How {@link formatNotes} lays the block out: the line width, whether
 * `--fetch-base` was passed (a merged base-hash-only or base-snapshot-mismatch
 * entry suggests it when not), the base release that flag would fetch, how to paint the `!`
 * marker (unpainted by default), and whether a merged entry names every
 * subject (`verbose`) rather than the first five and `(+N more)`.
 *
 * @example
 * ```ts
 * import type { FormatNotesOptions } from "./report-notes.js";
 *
 * const options: FormatNotesOptions = { width: 80, fetchBase: false, baseVersion: "1.6.1" };
 * ```
 */
export interface FormatNotesOptions {
  readonly width: number;
  readonly fetchBase: boolean;
  readonly baseVersion?: string | undefined;
  readonly warn?: ((text: string) => string) | undefined;
  readonly verbose?: boolean | undefined;
}

/** The most subjects a merged entry names before `(+N more)`. */
const MAX_SUBJECTS = 5;
/** The width of an entry's `  ! ` lead and its continuation indent. */
const LEAD_WIDTH = 4;

/** `subjects` joined: every one when `verbose`, else the first five then `(+N more)`. */
function subjectList(subjects: readonly string[], verbose: boolean): string {
  if (verbose) return subjects.join(", ");
  const shown = subjects.slice(0, MAX_SUBJECTS).join(", ");
  const more = subjects.length - MAX_SUBJECTS;
  return more > 0 ? `${shown} (+${String(more)} more)` : shown;
}

/**
 * The `--fetch-base` suggestion a merged base entry ends with: empty when the
 * flag was already passed, else naming `options.baseVersion` when known.
 */
function fetchBaseRemedy(options: FormatNotesOptions): string {
  if (options.fetchBase) return "";
  const release =
    options.baseVersion === undefined
      ? "that release"
      : `release ${options.baseVersion}`;
  return ` Add --fetch-base to download ${release} and merge the files it covers properly.`;
}

/** The one entry for two or more distinct subjects of `kind`. */
function mergedText(
  kind: GroupableNoteKind,
  subjects: readonly string[],
  options: FormatNotesOptions,
): string {
  const count = String(subjects.length);
  const list = subjectList(subjects, options.verbose === true);
  switch (kind) {
    case "base-hash-only":
      return `${count} files have no usable saved copy of their base, so they are compared by hash only: ${list}.${fetchBaseRemedy(options)}`;
    case "base-snapshot-mismatch":
      return `${count} saved base copies do not match the hash recorded in the lock (changed or corrupted), so they are compared by hash only: ${list}.${fetchBaseRemedy(options)}`;
    case "unreadable-file":
      return `${count} files could not be read and are left for review: ${list}. --update records each file's reason in .groundwork/update/plan.json.`;
    case "pack-not-ledgered":
      return `${count} packs have files in the project but no entry in ${LEDGER_PATH}, so they were not compared: ${list}.`;
    case "pack-unclassified":
      return `${count} packs could not be classified and were not compared: ${list}.`;
    default: {
      const exhaustive: never = kind;
      throw new Error(`unhandled note kind ${String(exhaustive)}`);
    }
  }
}

/** One deduplicated entry, in first-occurrence order. */
type Entry =
  | { readonly kind: "plain"; readonly text: string }
  | {
      readonly kind: GroupableNoteKind;
      readonly first: GroupableNote;
      readonly subjects: string[];
    };

/** `notes` deduplicated, each groupable kind collected at its first occurrence. */
function entriesOf(notes: readonly ReportNote[]): Entry[] {
  const entries: Entry[] = [];
  const plain = new Set<string>();
  const groups = new Map<GroupableNoteKind, Entry & { subjects: string[] }>();
  for (const note of notes) {
    if (typeof note === "string") {
      if (plain.has(note)) continue;
      plain.add(note);
      entries.push({ kind: "plain", text: note });
      continue;
    }
    const group = groups.get(note.kind);
    if (group === undefined) {
      const created = {
        kind: note.kind,
        first: note,
        subjects: [note.subject],
      };
      groups.set(note.kind, created);
      entries.push(created);
    } else if (!group.subjects.includes(note.subject)) {
      group.subjects.push(note.subject);
    }
  }
  return entries;
}

/**
 * The notes block: `[]` when there are no notes, else an empty line, a
 * `Notes` title and one entry per note -- `  ! ` and the text, wrapped to
 * `options.width` with continuation lines indented four spaces. Identical
 * plain notes, and groupable notes of the same kind and subject, print once;
 * two or more distinct subjects of one kind merge into one counted entry
 * naming at most five of them (every one when `options.verbose`); entries keep first-occurrence order. Only
 * the `!` marker goes through `options.warn`. Does not escape anything:
 * callers escape project-controlled text first.
 *
 * @throws `RangeError` when `options.width` is not a positive integer.
 *
 * @example
 * ```ts
 * import { formatNotes } from "./report-notes.js";
 *
 * const lines = formatNotes(["a tie in inference -- took the oldest"], {
 *   width: 80,
 *   fetchBase: false,
 * });
 * // ["", "Notes", "  ! a tie in inference -- took the oldest"]
 * ```
 */
export function formatNotes(
  notes: readonly ReportNote[],
  options: FormatNotesOptions,
): string[] {
  // Validates the width with wrap's own RangeError before any early return.
  wrap("", options.width);
  if (notes.length === 0) return [];
  const marker = (options.warn ?? ((text: string) => text))("!");
  const textWidth = Math.max(1, options.width - LEAD_WIDTH);
  const lines = ["", "Notes"];
  for (const entry of entriesOf(notes)) {
    const text =
      entry.kind === "plain"
        ? entry.text
        : entry.subjects.length === 1
          ? entry.first.text
          : mergedText(entry.kind, entry.subjects, options);
    const [first = "", ...rest] = wrap(text, textWidth);
    lines.push(`  ${marker} ${first}`);
    for (const line of rest) lines.push(`${" ".repeat(LEAD_WIDTH)}${line}`);
  }
  return lines;
}
