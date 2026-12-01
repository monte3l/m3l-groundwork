// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The `--json` documents of `--list-packs`, `--list-packs <dir>` and
 * `--check-update`: each built from the same report the text form renders,
 * by an allowlist projection (every field named here, nothing spread from an
 * internal object), and returned as the final pretty-printed string. Strings
 * carry the raw project text: JSON escapes control characters itself, so
 * nothing here goes through the terminal escaping of the text forms. Pure:
 * nothing here reads or writes anything but its arguments. The shapes are
 * public surface, documented in the README's `Scripting` section.
 */
import type { CheckUpdateReport } from "./check-update.js";
import type {
  PackInstallationReport,
  PackInstallStatus,
  ProjectOrigin,
} from "./pack-installation.js";
import type { PackManifest } from "./packs.js";
import type { GroupableNoteKind, ReportNote } from "./report-notes.js";
import type { UpdateBase } from "./update-base.js";
import type { UpdateAction } from "./update-classify.js";

/**
 * The `schemaVersion` every `--json` document starts with. Adding a field or
 * an enum value keeps it; renaming or removing a field, or changing what one
 * means, bumps it (a breaking change).
 */
const JSON_SCHEMA_VERSION = 1;

/** The command a document reports on, its `command` field. */
type JsonCommand = "list-packs" | "check-update";

/*
 * The public enum values, one table per source union. Each table is typed
 * `Record<Union, ...>`, so a member added to the source union fails to
 * compile here until it gets a deliberate JSON value (and a line in the
 * README's `Scripting` list). Projecting through a table rather than a
 * `switch` keeps this file free of runtime branches. Every value is today
 * the member's own name.
 */

/** `packs[].status` of `--list-packs <dir> --json`. */
const STATUS_JSON = {
  "not-installed": "not-installed",
  partial: "partial",
  installed: "installed",
  outdated: "outdated",
  damaged: "damaged",
  undetermined: "undetermined",
} as const satisfies Record<PackInstallStatus["status"], string>;

/** `packs[].source` of `--list-packs <dir> --json`. */
const PACK_SOURCE_JSON = {
  ledger: "ledger",
  detected: "detected",
} as const satisfies Record<PackInstallStatus["source"], string>;

/** `packs[].wiring` of `--list-packs <dir> --json`. */
const WIRING_JSON = {
  complete: "complete",
  partial: "partial",
  absent: "absent",
  "not-applicable": "not-applicable",
  unknown: "unknown",
} as const satisfies Record<PackInstallStatus["wiring"], string>;

/** `project.origin` of `--list-packs <dir> --json`. */
const ORIGIN_JSON = {
  adopted: "adopted",
  bootstrapped: "bootstrapped",
  "interrupted-adopt": "interrupted-adopt",
  unknown: "unknown",
} as const satisfies Record<ProjectOrigin["kind"], string>;

/** `base.source` of `--check-update --json`. */
const BASE_SOURCE_JSON = {
  flag: "flag",
  lock: "lock",
  inferred: "inferred",
} as const satisfies Record<UpdateBase["source"], string>;

/**
 * `files[].action` of `--check-update --json`. Only the actionable seven
 * reach the document (the report filters out `current`, `keep` and `skip`),
 * but the entry type carries the whole {@link UpdateAction} union, so the
 * table names all ten.
 */
const ACTION_JSON = {
  take: "take",
  merge: "merge",
  conflict: "conflict",
  review: "review",
  add: "add",
  delete: "delete",
  rename: "rename",
  current: "current",
  keep: "keep",
  skip: "skip",
} as const satisfies Record<UpdateAction, string>;

/**
 * `notes[].kind` of `--check-update --json` for a grouped note. `other` is
 * reserved for a plain-sentence note and must never become a
 * {@link GroupableNoteKind}.
 */
const NOTE_KIND_JSON = {
  "base-hash-only": "base-hash-only",
  "base-snapshot-mismatch": "base-snapshot-mismatch",
  "unreadable-file": "unreadable-file",
  "pack-not-ledgered": "pack-not-ledgered",
  "pack-unclassified": "pack-unclassified",
} as const satisfies Record<GroupableNoteKind, string>;

/** The fields every document opens with, in this order. */
function header(
  command: JsonCommand,
  cliVersion: string,
): {
  readonly schemaVersion: number;
  readonly command: JsonCommand;
  readonly cliVersion: string;
} {
  return { schemaVersion: JSON_SCHEMA_VERSION, command, cliVersion };
}

/**
 * `doc` pretty-printed with two-space indentation, without a trailing
 * newline (callers print it with `console.log`). `JSON.stringify` can throw
 * (a `BigInt`, a cycle, a throwing `toJSON`) or return `undefined` instead of
 * a string (a bare `undefined`, function or symbol, or a `toJSON` returning
 * one); either way this throws an `Error` naming `command` rather than
 * printing a partial document or the word "undefined". A thrown failure is
 * chained as `cause`; an `undefined` result has none.
 *
 * @param command - The flag the document belongs to, as the message names
 *   it (e.g. `--check-update`).
 * @throws `Error` `could not serialize the <command> JSON document`.
 *
 * @example
 * ```ts
 * import { serializeJson } from "./json-output.js";
 *
 * console.log(serializeJson("--list-packs", { schemaVersion: 1 }));
 * ```
 */
export function serializeJson(command: string, doc: unknown): string {
  const message = `could not serialize the ${command} JSON document`;
  let text: unknown;
  try {
    text = JSON.stringify(doc, null, 2);
  } catch (cause) {
    throw new Error(message, { cause });
  }
  if (typeof text !== "string") throw new Error(message);
  return text;
}

/** A manifest's four catalogue fields, projected one by one. */
function catalogueFields(pack: {
  readonly name: string;
  readonly modes: readonly string[];
  readonly summary: string;
  readonly description: string;
}): {
  name: string;
  modes: string[];
  summary: string;
  description: string;
} {
  return {
    name: pack.name,
    modes: [...pack.modes],
    summary: pack.summary,
    description: pack.description,
  };
}

/**
 * The `--list-packs --json` document: `schemaVersion`, `command`
 * (`"list-packs"`), `cliVersion`, then `packs` -- each manifest's `name`,
 * `modes`, `summary` and `description`, in the order given (the caller
 * passes `listPackNames()` order).
 *
 * @throws `Error` naming the command when the document cannot be serialized.
 *
 * @example
 * ```ts
 * import { packCatalogueJson } from "./json-output.js";
 * import { listPackNames, loadPack } from "./packs.js";
 *
 * const manifests = listPackNames().map((name) => loadPack(name).manifest);
 * console.log(packCatalogueJson(manifests, "1.6.1"));
 * ```
 */
export function packCatalogueJson(
  manifests: readonly PackManifest[],
  cliVersion: string,
): string {
  return serializeJson("--list-packs", {
    ...header("list-packs", cliVersion),
    packs: manifests.map(catalogueFields),
  });
}

/**
 * The `--list-packs <dir> --json` document: the common header, `project`
 * (`origin`: `adopted`, `bootstrapped`, `interrupted-adopt` or `unknown`,
 * and its `evidence`), `packs` in the report's own order (not the text
 * table's status sort) -- the catalogue fields, `status`
 * (`not-installed`, `partial`, `installed`, `outdated`, `damaged` -- a
 * ledger pack with a file missing -- or `undetermined`), `source` (`ledger`
 * or `detected`), `ledgerVersion` only for an `outdated` pack, every
 * `files` path (`present`, `absent`, `modified`, uncapped) and `wiring` --
 * then `notes`, the report's undetermined strings unchanged.
 *
 * @throws `Error` naming the command when the document cannot be serialized.
 *
 * @example
 * ```ts
 * import { packStatusJson } from "./json-output.js";
 * import { inspectPackInstallations } from "./pack-installation.js";
 *
 * console.log(packStatusJson(inspectPackInstallations("./my-project"), "1.6.1"));
 * ```
 */
export function packStatusJson(
  report: PackInstallationReport,
  cliVersion: string,
): string {
  return serializeJson("--list-packs", {
    ...header("list-packs", cliVersion),
    project: {
      origin: ORIGIN_JSON[report.origin.kind],
      evidence: [...report.origin.evidence],
    },
    packs: report.packs.map((entry) => {
      const { status } = entry;
      return {
        ...catalogueFields(entry),
        status: STATUS_JSON[status.status],
        source: PACK_SOURCE_JSON[status.source],
        ...(entry.ledgerVersion === undefined
          ? {}
          : { ledgerVersion: entry.ledgerVersion }),
        files: {
          present: [...status.files.present],
          absent: [...status.files.absent],
          modified: [...status.files.modified],
        },
        wiring: WIRING_JSON[status.wiring],
      };
    }),
    notes: [...report.undetermined],
  });
}

/**
 * One note as `{ kind, subject, text }`, a plain sentence as
 * `{ kind: "other", text }`. `other` is reserved for plain notes: never add
 * it to {@link GroupableNoteKind}, or a grouped note and a plain one would
 * share a kind.
 */
function noteFields(note: ReportNote): {
  kind: string;
  subject?: string;
  text: string;
} {
  return typeof note === "string"
    ? { kind: "other", text: note }
    : {
        kind: NOTE_KIND_JSON[note.kind],
        subject: note.subject,
        text: note.text,
      };
}

/**
 * `notes` projected by {@link noteFields}, exact duplicates dropped, first
 * occurrence kept. Only an exact (kind, subject, text) repeat is dropped: for
 * one (kind, subject) the JSON keeps every distinct `text`, while the text
 * view shows only the first.
 */
function uniqueNotes(
  notes: readonly ReportNote[],
): ReturnType<typeof noteFields>[] {
  const seen = new Set<string>();
  const out: ReturnType<typeof noteFields>[] = [];
  for (const note of notes) {
    const projected = noteFields(note);
    const key = JSON.stringify([
      projected.kind,
      projected.subject ?? null,
      projected.text,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(projected);
  }
  return out;
}

/**
 * The `--check-update --json` document, from the same report the text form
 * renders: the common header (`cliVersion` is the report's running
 * version), `status` (`update-available` exactly when the exit code is 3,
 * else `up-to-date`), `base` (`version`, `source`: `flag`, `lock` or
 * `inferred`), `upstream` (`core` counts or `null`, and each differing
 * pack's counts and `manifestChanged`), `files` (every entry an update would
 * act on, in the classifier's order, uncapped: `path`, `action`, `reason`,
 * and `renamedTo` for a rename), `notes` (unmerged: a grouped note as
 * `kind`, `subject`, `text`, a plain sentence as kind `other`; exact
 * duplicates dropped, so one (kind, subject) can keep several distinct
 * texts where the text view shows only the first), `skipped`, `changedUpstreamFiles`, and `next`:
 * `{ command }` -- `nextCommand`, built by the same function as the text
 * `Next` line -- or `null` when no update is available.
 *
 * @throws `Error` naming the command when the document cannot be serialized.
 *
 * @example
 * ```ts
 * import { checkUpdateJson } from "./json-output.js";
 *
 * // `report` is the CheckUpdateReport runCheckUpdate built.
 * console.log(checkUpdateJson(report, "npx @monte3l/groundwork@1.6.1 . --update"));
 * ```
 */
export function checkUpdateJson(
  report: CheckUpdateReport,
  nextCommand: string | undefined,
): string {
  const { core, packs } = report.upstream;
  return serializeJson("--check-update", {
    ...header("check-update", report.cliVersion),
    status: report.available ? "update-available" : "up-to-date",
    base: {
      version: report.base.version,
      source: BASE_SOURCE_JSON[report.base.source],
    },
    upstream: {
      core:
        core === undefined
          ? null
          : { changed: core.changed, added: core.added, removed: core.removed },
      packs: packs.map((pack) => ({
        name: pack.name,
        changed: pack.changed,
        added: pack.added,
        removed: pack.removed,
        manifestChanged: pack.manifestChanged,
      })),
    },
    files: report.files.map((entry) => ({
      path: entry.path,
      action: ACTION_JSON[entry.action],
      reason: entry.reason,
      ...(entry.renamedTo === undefined ? {} : { renamedTo: entry.renamedTo }),
    })),
    notes: uniqueNotes(report.notes),
    skipped: report.skipped,
    changedUpstreamFiles: report.changedUpstreamFiles,
    next: nextCommand === undefined ? null : { command: nextCommand },
  });
}
