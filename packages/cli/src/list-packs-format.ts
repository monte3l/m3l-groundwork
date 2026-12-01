// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The text `--list-packs` and `--list-packs <dir>` print, as lines. Pure:
 * main.ts gathers the packs or the installation report and writes the lines.
 */

import { escapeControls } from "./format-error.js";
import { PACK_STATUS_LABELS } from "./pack-installation.js";
import type {
  PackInstallationReport,
  PackInstallStatus,
  ProjectOrigin,
} from "./pack-installation.js";
import { formatTable, shellQuote } from "./text-layout.js";

/**
 * {@link escapeControls}, then every line break it normalised to `\n` is
 * rendered as the literal text `\n`, so a project-controlled value always
 * prints on the one line it was given and cannot forge a line of its own.
 */
function escapeInline(text: string): string {
  return escapeControls(text).replaceAll("\n", "\\n");
}

/** One pack as the bare `--list-packs` lists it. */
interface CatalogPack {
  readonly name: string;
  readonly modes: readonly string[];
  readonly summary: string;
}

/**
 * The bare `--list-packs` output: a `PACK MODES SUMMARY` table (modes joined
 * with `, `, the summary wrapped to `width`), a blank line, then how to
 * install a pack and how to see a project's packs. Pack names, modes and
 * summaries come from this package's own templates and print as they are.
 *
 * @example
 * ```ts
 * import { formatPackCatalog } from "./list-packs-format.js";
 *
 * const lines = formatPackCatalog(
 *   [{ name: "quality", modes: ["fresh", "adopt"], summary: "File-size gate" }],
 *   80,
 * );
 * console.log(lines.join("\n"));
 * ```
 */
export function formatPackCatalog(
  packs: readonly CatalogPack[],
  width: number,
): string[] {
  const table = formatTable(
    ["PACK", "MODES", "SUMMARY"],
    packs.map(({ name, modes, summary }) => [name, modes.join(", "), summary]),
    width,
  );
  return [
    table.header,
    ...table.rows.flat(),
    "",
    "Install:  --pack <name> when creating a project, --add-pack <name> in an existing one",
    "Status of a project's packs:  npx @monte3l/groundwork --list-packs <dir>",
  ];
}

/** How the `Project:` line words each {@link ProjectOrigin} kind, and whether its evidence is printed under it. */
function originLines(origin: ProjectOrigin): string[] {
  const evidence = origin.evidence.map((line) => `  ${escapeInline(line)}`);
  switch (origin.kind) {
    case "adopted":
      return ["Project: adopted by groundwork"];
    case "bootstrapped":
      return ["Project: bootstrapped by groundwork"];
    case "interrupted-adopt":
      return ["Project: an adopt run that did not finish", ...evidence];
    case "unknown":
      return ["Project: not set up by groundwork", ...evidence];
    default: {
      const unhandled: never = origin;
      throw new Error(`unhandled project origin ${JSON.stringify(unhandled)}`);
    }
  }
}

/** The row order of `--list-packs <dir>`: installed first, not installed last. */
const STATUS_RANK: Readonly<Record<PackInstallStatus["status"], number>> = {
  installed: 0,
  outdated: 1,
  damaged: 2,
  partial: 3,
  undetermined: 4,
  "not-installed": 5,
};

/** The most paths one detail line names before `(+N more)`. */
const MAX_DETAIL_PATHS = 5;

/** `label: a, b, ...` for up to {@link MAX_DETAIL_PATHS} paths, then `(+N more)`; no line for no paths. */
function pathsLine(label: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const shown = paths.slice(0, MAX_DETAIL_PATHS).map(escapeInline).join(", ");
  const more = paths.length - MAX_DETAIL_PATHS;
  return [`  ${label}: ${shown}${more > 0 ? ` (+${String(more)} more)` : ""}`];
}

/**
 * The indented lines under a partial, outdated or damaged pack's row: its
 * missing and changed files, why a partial pack with every file in place is
 * partial (its wiring), and which CLI installed an outdated one. None for any
 * other status.
 */
function detailLines(entry: PackInstallationReport["packs"][number]): string[] {
  const { status, ledgerVersion } = entry;
  if (
    status.status !== "partial" &&
    status.status !== "outdated" &&
    status.status !== "damaged"
  ) {
    return [];
  }
  const files = [
    ...pathsLine("missing", status.files.absent),
    ...pathsLine("changed", status.files.modified),
  ];
  const wiring =
    status.status === "partial" &&
    files.length === 0 &&
    (status.wiring === "partial" || status.wiring === "absent")
      ? ["  wiring: not fully merged into the project's settings"]
      : [];
  const installedBy =
    status.status === "outdated" && ledgerVersion !== undefined
      ? [
          `  installed by CLI ${escapeInline(ledgerVersion)}; this CLI ships a different copy (see --check-update)`,
        ]
      : [];
  return [...files, ...wiring, ...installedBy];
}

/**
 * The `--list-packs <dir>` output: `Project: <origin>` (with its evidence
 * indented under it for an interrupted adopt run or an unrecognized
 * directory), a blank line, a `PACK STATUS SUMMARY` table sorted installed,
 * outdated, damaged, partial, undetermined, not installed and then by name
 * (a pack that cannot be adopted has ` (fresh mode only)` after its summary,
 * and a partial, outdated or damaged pack has indented detail lines under its
 * row), then, when some pack is not installed or damaged, a blank line and
 * the hints: `Add one:` (how to add a pack to `targetDir`) when some pack is
 * not installed, and `Repair:` (how to restage the first damaged pack in
 * table order with `--reinstall`) when some pack is damaged. `targetDir` is
 * escaped, then single-quoted for a POSIX shell by `shellQuote` unless it is
 * only safe characters, so either line can be pasted. Last, after a blank
 * line, every undetermined note as a `note:` line. The origin evidence, the notes, the directory and
 * the ledger's CLI version can carry project-controlled text, so each is
 * escaped: no control character reaches the terminal raw, and none can break
 * the line it sits on.
 *
 * @example
 * ```ts
 * import process from "node:process";
 * import { formatPackStatus } from "./list-packs-format.js";
 * import { inspectPackInstallations } from "./pack-installation.js";
 * import { outputWidth } from "./text-layout.js";
 *
 * const report = inspectPackInstallations("./my-project");
 * console.log(formatPackStatus(report, "./my-project", outputWidth(process.stdout)).join("\n"));
 * ```
 */
export function formatPackStatus(
  report: PackInstallationReport,
  targetDir: string,
  width: number,
): string[] {
  const packs = [...report.packs].sort(
    (a, b) =>
      STATUS_RANK[a.status.status] - STATUS_RANK[b.status.status] ||
      a.name.localeCompare(b.name, "en"),
  );
  const table = formatTable(
    ["PACK", "STATUS", "SUMMARY"],
    packs.map(({ name, modes, summary, status }) => [
      name,
      PACK_STATUS_LABELS[status.status],
      modes.includes("adopt") ? summary : `${summary} (fresh mode only)`,
    ]),
    width,
  );
  const rows = packs.flatMap((entry, index) => [
    ...(table.rows[index] ?? []),
    ...detailLines(entry),
  ]);
  const quotedDir = shellQuote(escapeInline(targetDir));
  const addOne = packs.some((p) => p.status.status === "not-installed")
    ? [`Add one:  npx @monte3l/groundwork ${quotedDir} --add-pack <name>`]
    : [];
  const damaged = packs.find((p) => p.status.status === "damaged");
  const repair =
    damaged === undefined
      ? []
      : [
          `Repair:  npx @monte3l/groundwork ${quotedDir} --add-pack ${damaged.name} --reinstall`,
        ];
  const hints =
    addOne.length + repair.length > 0 ? ["", ...addOne, ...repair] : [];
  const notes =
    report.undetermined.length > 0
      ? [
          "",
          ...report.undetermined.map((note) => `note: ${escapeInline(note)}`),
        ]
      : [];
  return [
    ...originLines(report.origin),
    "",
    table.header,
    ...rows,
    ...hints,
    ...notes,
  ];
}
