// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `m3l-groundwork <dir> --check-update [--base-version <x.y.z>] [--verbose]`:
 * offline and read-only, reports whether the running CLI's templates differ
 * from the release the project was installed from, which of the project's
 * files an update would touch, and the exact command that applies it. Exit code 0 when up to date, 3
 * when an update is available; a bad invocation or an unsuitable target is a
 * `CliUsageError` (exit 2), anything else an `Error` (exit 1).
 */
import process from "node:process";
import type { FetchedBase, RunNpm } from "./fetch-base.js";
import { resolveCliVersion } from "./inventory.js";
import { checkUpdateJson } from "./json-output.js";
import { LOCK_FILE } from "./lock.js";
import type { Lock } from "./lock.js";
import { loadMigrations } from "./migrations.js";
import {
  compareVersions,
  inspectPackInstallations,
  LEDGER_PATH,
  PACK_STATUS_LABELS,
  projectNameOf,
  readInstalledPacksLedger,
} from "./pack-installation.js";
import type { LedgerEntry } from "./pack-installation.js";
import { packsRootDir } from "./packs.js";
import { planPluginCopies } from "./plugin-copies.js";
import { CUSTOMIZE_COMMAND } from "./groundwork-plugin.js";
import type { ReportNote } from "./report-notes.js";
import type { TemplateHistory } from "./template-history.js";
import { paint } from "./term.js";
import { shellQuote } from "./text-layout.js";
import { buildTheirsTree } from "./theirs-tree.js";
import { buildTokens } from "./tokens.js";
import { diffAgainstHistory, resolveUpdateBase } from "./update-base.js";
import type { FileDiff, UpdateBase } from "./update-base.js";
import { classifyProject } from "./update-classify.js";
import type { UpdateFileEntry } from "./update-classify.js";
import {
  ACTION_WORDING,
  assertUpdatableOrigin,
  assertUpdateTarget,
  escapeInline,
  fetchedBaseFor,
  installedCoreDir,
  isActionable,
  isUpdateAvailable,
  ledgerPackDropped,
  ledgerPackVersions,
  messageOf,
  notesBlock,
  requireTemplateHistory,
  updateOrigin,
} from "./update-common.js";

/**
 * `--check-update`'s options: the project directory, the `--base-version`
 * override when given, `--fetch-base`, `--verbose` (list every file with
 * its reason, and every note subject; no effect with `json`), and `--json`
 * (print one JSON document instead of the text).
 *
 * @example
 * ```ts
 * const options: CheckUpdateOptions = { targetDir: "/path/to/project", baseVersion: "1.4.0", fetchBase: true, verbose: true, json: false };
 * ```
 */
export interface CheckUpdateOptions {
  readonly targetDir: string;
  readonly baseVersion?: string | undefined;
  readonly fetchBase?: boolean | undefined;
  readonly verbose?: boolean | undefined;
  readonly json?: boolean | undefined;
}

/**
 * Optional overrides for {@link runCheckUpdate}: the loaded template history
 * (default: `loadTemplateHistory()`), the running CLI version (default:
 * `resolveCliVersion()`) and the running CLI's `templates/core` (default:
 * the installed one, which must be readable; an explicit directory that is
 * absent is compared as an empty tree); for the preview of what an update
 * would do,
 * the classifier (default: `classifyProject`), the theirs-tree builder
 * (default: `buildTheirsTree`) and the migrations file (default: the
 * shipped one); for `--fetch-base`, how `npm` runs (default: spawned with
 * no shell).
 *
 * @example
 * ```ts
 * const deps: CheckUpdateDeps = { runningVersion: "1.5.0" };
 * ```
 */
export interface CheckUpdateDeps {
  readonly history?: { history: TemplateHistory } | { note: string };
  readonly runningVersion?: string;
  readonly coreDir?: string;
  readonly classify?: typeof classifyProject;
  readonly buildTheirs?: typeof buildTheirsTree;
  readonly migrationsPath?: string;
  readonly runNpm?: RunNpm;
}

/** Exit code: the project's templates match the running CLI's. */
const UP_TO_DATE = 0;
/** Exit code: the running CLI ships different templates. */
const UPDATE_AVAILABLE = 3;

/** Refuses a `targetDir` that is not an existing directory, creating nothing. */
function assertDirectory(targetDir: string): void {
  assertUpdateTarget(
    targetDir,
    "--check-update",
    "a bootstrapped or adopted project to inspect",
  );
}

function fileCount(diff: FileDiff): number {
  return diff.changed.length + diff.added.length + diff.removed.length;
}

/** `diff`'s changed, added and removed counts. */
function countsOf(diff: FileDiff): UpstreamCounts {
  return {
    changed: diff.changed.length,
    added: diff.added.length,
    removed: diff.removed.length,
  };
}

function hasChanges(diff: FileDiff): boolean {
  return fileCount(diff) > 0;
}

/** The preview's injectable parts (see {@link CheckUpdateDeps}). */
interface PreviewDeps {
  readonly classify: typeof classifyProject;
  readonly buildTheirs: typeof buildTheirsTree;
  readonly migrationsPath: string | undefined;
}

/**
 * The entries an update would act on (empty when the classifier did not
 * run), the preview's notes, how many comparisons it skipped, and whether
 * an update would change the project (`undefined` when the classifier did
 * not run).
 */
interface UpdatePreview {
  readonly files: readonly UpdateFileEntry[];
  readonly notes: readonly ReportNote[];
  readonly skipped: number;
  readonly available: boolean | undefined;
}

/**
 * The classifier's actionable entries (in its order) and its notes: builds the running CLI's theirs tree, classifies the project
 * against it, and removes the tree before returning. Never throws for a
 * preview failure: a tree that cannot be built, damaged migrations, a
 * classifier failure or a ledger pack this CLI no longer ships is a note
 * counted in `skipped`, and a tree that cannot be removed is a note naming
 * the leftover directory.
 */
function updatePreview(
  targetDir: string,
  history: TemplateHistory,
  input: {
    readonly lock: Lock | undefined;
    readonly baseVersion: string;
    readonly runningVersion: string;
    readonly coreDir: string;
    readonly packNames: readonly string[];
    readonly ledger: readonly LedgerEntry[];
    readonly packVersions: Readonly<Record<string, string>>;
    readonly packDropped: Readonly<Record<string, readonly string[]>>;
    readonly outdatedPacks: number;
    readonly tokens: Lock["tokens"];
    readonly fetchedBase: FetchedBase | undefined;
  },
  deps: PreviewDeps,
): UpdatePreview {
  const notes: ReportNote[] = [];
  let skipped = 0;
  const loaded = loadMigrations(deps.migrationsPath);
  if ("note" in loaded) {
    notes.push(loaded.note);
    skipped += 1;
  }
  const migrations = "migrations" in loaded ? loaded.migrations : [];
  const { tokens } = input;
  let theirs: ReturnType<typeof buildTheirsTree>;
  try {
    // What an update without --plugin-installed would do: every guard and
    // /customize copy the project has stays.
    const copies = planPluginCopies({
      targetDir,
      lock: input.lock,
      ledger: input.ledger,
      confirmed: false,
    });
    theirs = deps.buildTheirs({
      tokens,
      packNames: input.packNames,
      coreDir: input.coreDir,
      copies,
    });
  } catch (error) {
    notes.push(`update preview skipped: ${messageOf(error)}`);
    return {
      files: [],
      notes,
      skipped: skipped + 1,
      available: undefined,
    };
  }
  let files: readonly UpdateFileEntry[] = [];
  let available: boolean | undefined;
  try {
    for (const name of theirs.missingPacks) {
      notes.push(
        `pack "${name}" no longer ships with this CLI -- its files are left alone`,
      );
      skipped += 1;
    }
    const result = deps.classify({
      targetDir,
      lock: input.lock,
      history,
      baseVersion: input.baseVersion,
      ledgerPacks: input.packNames,
      tokens,
      theirsDir: theirs.dir,
      theirsSources: theirs.sources,
      migrations,
      runningVersion: input.runningVersion,
      origin: updateOrigin(targetDir, input.lock),
      missingPacks: theirs.missingPacks,
      ledgerPackVersions: input.packVersions,
      ledgerPackDropped: input.packDropped,
      fetchedBase: input.fetchedBase,
    });
    notes.push(...result.notes);
    skipped += result.notes.length;
    available = isUpdateAvailable(result.entries, input.outdatedPacks);
    files = result.entries.filter(({ action }) => isActionable(action));
  } catch (error) {
    notes.push(`update preview skipped: ${messageOf(error)}`);
    skipped += 1;
  } finally {
    try {
      theirs.cleanup();
    } catch (error) {
      // Best effort: a leftover temp directory never replaces the report
      // or the preview's own failure; it is reported so it can be removed.
      notes.push(
        `could not remove the temporary directory ${theirs.dir} (${messageOf(error)}) -- remove it by hand`,
      );
    }
  }
  return { files, notes, skipped, available };
}

/**
 * The verdict `--check-update` opens with: an update would change the
 * project; up to date with nothing changed upstream; up to date although
 * upstream changed (the project already matches or keeps those files); or
 * up to date only as far as the comparisons that ran go.
 *
 * @example
 * ```ts
 * const verdict: CheckUpdateVerdict = "update-available";
 * ```
 */
type CheckUpdateVerdict =
  | "update-available"
  | "up-to-date"
  | "up-to-date-upstream-changed"
  | "up-to-date-skipped";

/**
 * How many files changed, were added and were removed upstream.
 *
 * @example
 * ```ts
 * const counts: UpstreamCounts = { changed: 3, added: 1, removed: 0 };
 * ```
 */
interface UpstreamCounts {
  readonly changed: number;
  readonly added: number;
  readonly removed: number;
}

/**
 * Everything `--check-update` found, before any of it is rendered: the
 * verdict, the base (version and where it came from) and the running CLI
 * version, the upstream counts (core only when it differs, each ledger pack
 * that differs), the files an update would act on (actionable entries only,
 * in the classifier's order), the notes, how many comparisons were
 * skipped, how many files changed upstream in total, and whether an update
 * is available (the exit code). {@link renderCheckUpdate} turns it into
 * lines.
 *
 * @example
 * ```ts
 * const report: CheckUpdateReport = {
 *   verdict: "up-to-date",
 *   base: { version: "1.6.1", source: "lock" },
 *   cliVersion: "1.6.1",
 *   upstream: { core: undefined, packs: [] },
 *   files: [],
 *   notes: [],
 *   skipped: 0,
 *   changedUpstreamFiles: 0,
 *   available: false,
 * };
 * ```
 */
export interface CheckUpdateReport {
  readonly verdict: CheckUpdateVerdict;
  readonly base: {
    readonly version: string;
    readonly source: UpdateBase["source"];
  };
  readonly cliVersion: string;
  readonly upstream: {
    readonly core: UpstreamCounts | undefined;
    readonly packs: readonly (UpstreamCounts & {
      readonly name: string;
      readonly manifestChanged: boolean;
    })[];
  };
  readonly files: readonly UpdateFileEntry[];
  readonly notes: readonly ReportNote[];
  readonly skipped: number;
  readonly changedUpstreamFiles: number;
  readonly available: boolean;
}

/**
 * How the verdict names each base source: `(base <label>)` when an update is
 * available, `(<label>)` when up to date.
 */
const SOURCE_LABELS: Readonly<Record<UpdateBase["source"], string>> = {
  flag: "from --base-version",
  lock: `from ${LOCK_FILE}`,
  inferred: "inferred from your files",
};

/** The most files a group lists before `+N more`, unless verbose. */
const MAX_LISTED_FILES = 10;

/** The verdict line, unpainted, every version escaped. */
function verdictText(report: CheckUpdateReport): string {
  const base = escapeInline(report.base.version);
  const cli = escapeInline(report.cliVersion);
  const label = SOURCE_LABELS[report.base.source];
  switch (report.verdict) {
    case "update-available":
      return `Update available: ${base} -> ${cli} (base ${label})`;
    case "up-to-date":
      return `Up to date: base ${base} (${label}), CLI ${cli}`;
    case "up-to-date-upstream-changed":
      return `Up to date: ${String(report.changedUpstreamFiles)} file(s) changed upstream, but your project already matches or keeps them (base ${base}, CLI ${cli})`;
    case "up-to-date-skipped":
      return `Up to date, but ${String(report.skipped)} comparison(s) were skipped -- see Notes (base ${base}, CLI ${cli})`;
    default: {
      const exhaustive: never = report.verdict;
      throw new Error(`unhandled verdict ${String(exhaustive)}`);
    }
  }
}

/** `<c> changed, <a> added, <r> removed`. */
function countsText(counts: UpstreamCounts): string {
  return `${String(counts.changed)} changed, ${String(counts.added)} added, ${String(counts.removed)} removed`;
}

/** The `Upstream changes` section, or `[]` when nothing differs. */
function upstreamSection(report: CheckUpdateReport): string[] {
  const { core, packs } = report.upstream;
  if (core === undefined && packs.length === 0) return [];
  const lines = ["", "Upstream changes"];
  if (core !== undefined) lines.push(`  core: ${countsText(core)}`);
  for (const pack of packs) {
    const manifest = pack.manifestChanged ? ", manifest changed" : "";
    lines.push(
      `  pack "${escapeInline(pack.name)}": ${countsText(pack)}${manifest}`,
    );
  }
  return lines;
}

/** One file line: `path` (or `old -> new`), with ` -- reason` when verbose. */
function fileLine(entry: UpdateFileEntry, verbose: boolean): string {
  const renamed =
    entry.renamedTo === undefined ? "" : ` -> ${escapeInline(entry.renamedTo)}`;
  const reason = verbose ? ` -- ${escapeInline(entry.reason)}` : "";
  return `    ${escapeInline(entry.path)}${renamed}${reason}`;
}

/**
 * The `What an update would do to your files` section, one group per
 * action in {@link ACTION_WORDING} order, or `[]` when no file would change.
 */
function filesSection(report: CheckUpdateReport, verbose: boolean): string[] {
  if (report.files.length === 0) return [];
  const lines = ["", "What an update would do to your files"];
  for (const [action, label] of ACTION_WORDING) {
    const group = report.files.filter((entry) => entry.action === action);
    if (group.length === 0) continue;
    lines.push(`  ${label} (${String(group.length)})`);
    const shown = verbose ? group : group.slice(0, MAX_LISTED_FILES);
    for (const entry of shown) lines.push(fileLine(entry, verbose));
    const more = group.length - shown.length;
    if (more > 0) {
      lines.push(`    +${String(more)} more (run with --verbose to list them)`);
    }
  }
  return lines;
}

/**
 * Whether a note says some base is known only by its hash, so `--update`
 * should fetch the base release to merge those files properly.
 */
function needsFetchBase(notes: readonly ReportNote[]): boolean {
  return notes.some(
    (note) =>
      typeof note !== "string" &&
      (note.kind === "base-hash-only" ||
        note.kind === "base-snapshot-mismatch"),
  );
}

/**
 * The exact `--update` command for `report`, or `undefined` when no update
 * is available: `npx @monte3l/groundwork@<cli> <dir> --update`, pinned to
 * `report.cliVersion`, `dir` single-quoted for a POSIX shell by
 * {@link shellQuote} unless it is only safe characters, repeating
 * `--base-version` when the base came from it and `--fetch-base` when it was
 * passed or a note says some base is known only by its hash. The one builder
 * behind both the text `Next` line and the JSON `next.command`, so the two
 * cannot drift: `prepare` runs on every project-controlled string before it
 * is placed (the text form passes `escapeInline`, the JSON form the identity,
 * leaving escaping to JSON), and `targetDir` is prepared the same way.
 */
function nextCommand(
  report: CheckUpdateReport,
  options: { readonly targetDir: string; readonly fetchBase: boolean },
  prepare: (text: string) => string,
): string | undefined {
  if (!report.available) return undefined;
  const baseFlag =
    report.base.source === "flag"
      ? ` --base-version ${prepare(report.base.version)}`
      : "";
  const fetchFlag =
    options.fetchBase || needsFetchBase(report.notes) ? " --fetch-base" : "";
  return `npx @monte3l/groundwork@${prepare(report.cliVersion)} ${shellQuote(prepare(options.targetDir))} --update${baseFlag}${fetchFlag}`;
}

/** The `Next` section, or `[]` when no update is available. */
function nextSection(
  report: CheckUpdateReport,
  options: { readonly targetDir: string; readonly fetchBase: boolean },
): string[] {
  const command = nextCommand(report, options, escapeInline);
  if (command === undefined) return [];
  return [
    "",
    "Next",
    `  ${command}`,
    `  then run ${CUSTOMIZE_COMMAND} update in Claude Code (/customize update until the groundwork plugin is installed)`,
  ];
}

/**
 * The lines `--check-update` prints for `report`, without printing them.
 * The verdict comes first (painted as a warning when an update is available
 * or comparisons were skipped, as a success otherwise, and plain when
 * `options.stream` -- default `process.stdout` -- is not a TTY), then, each
 * only when non-empty and after a blank line: `Upstream changes` (core and
 * per-pack counts); `What an update would do to your files` (one group per
 * action -- update cleanly, need a merge, conflict, need review, new,
 * removed, renamed -- headed `label (count)`, at most ten paths per group
 * then `+N more`, or with `options.verbose` every path with its reason);
 * the `Notes` block (with `options.verbose`, a merged note names every
 * subject); and, only when an update is available, `Next`: the exact
 * `--update` command, pinned to `report.cliVersion`
 * (`npx @monte3l/groundwork@<cli> <dir> --update`), for `options.targetDir`
 * (single-quoted for a POSIX shell unless it is only safe characters;
 * repeating `--base-version` when the base came from it, and `--fetch-base`
 * when it was passed or a note says some base is known only by its hash),
 * then `/customize update`.
 * Every project-controlled string is escaped. Never changes `report`.
 *
 * @example
 * ```ts
 * import { renderCheckUpdate } from "./check-update.js";
 *
 * const lines = renderCheckUpdate(report, {
 *   targetDir: "./my-project",
 *   fetchBase: false,
 *   verbose: false,
 * });
 * for (const line of lines) console.log(line);
 * ```
 */
export function renderCheckUpdate(
  report: CheckUpdateReport,
  options: {
    readonly targetDir: string;
    readonly fetchBase: boolean;
    readonly verbose: boolean;
    readonly stream?: { readonly columns?: number; readonly isTTY?: boolean };
  },
): string[] {
  const stream = options.stream ?? process.stdout;
  const role =
    report.verdict === "update-available" ||
    report.verdict === "up-to-date-skipped"
      ? "warning"
      : "success";
  return [
    paint(stream, role, verdictText(report)),
    ...upstreamSection(report),
    ...filesSection(report, options.verbose),
    ...notesBlock(report.notes, {
      fetchBase: options.fetchBase,
      baseVersion: report.base.version,
      verbose: options.verbose,
      stream,
    }),
    ...nextSection(report, options),
  ];
}

/**
 * Runs `--check-update` against `options.targetDir` and returns the exit
 * code: 0 when up to date, 3 when an update is available -- the test
 * `--update` shares (`isUpdateAvailable`): when the preview ran, an entry
 * an update would act on or an outdated ledger pack; when it could not,
 * any upstream difference. Everything is computed before anything is
 * printed, then {@link renderCheckUpdate} lays it out and each line goes
 * through `console.log`: the verdict first (`Update available: <base> -> <cli> (base from <source>)`,
 * or `(base inferred from your files)`,
 * or one of three `Up to date` forms -- plain,
 * upstream changed but the project already matches or keeps those files, or
 * comparisons were skipped), then the upstream counts, the files an update
 * would touch (with `options.verbose`, every one and its reason), the
 * `Notes` block (migrations or packs the preview could not use, a tie in
 * inference, the project inspection's notes, a ledger pack that could not
 * be compared, a pack whose files show it installed -- or could not be
 * classified -- without a ledger entry; repeated notes of one kind grouped,
 * see `formatNotes`), and, when an update is available, the `Next`
 * command. A base at or above the running version skips the core
 * comparison and the preview; ledger packs recorded at an older version are
 * still compared. The preview's temporary theirs tree is always removed.
 * With `options.fetchBase`, and only when the preview runs, the base
 * release is fetched from npm (the one network step) when `--base-version`
 * was given or some base is known only by its hash, and the preview
 * compares against its files. Never writes anything. With `options.json`,
 * the same report is printed instead as one JSON document
 * (`checkUpdateJson`, a single `console.log`; nothing else reaches stdout,
 * warnings stay on stderr) and the exit code is unchanged.
 *
 * @throws `CliUsageError` (exit 2) when the target is missing or not a
 * directory, holds an unfinished adopt run, is of unknown origin with no
 * lock (even with `--base-version`), or when {@link resolveUpdateBase}
 * refuses (an invalid lock, a lock newer than the CLI, no resolvable base),
 * or when `--fetch-base` was asked to fetch and the fetch failed.
 * A plain `Error` (exit 1) when the shipped template history or the CLI's
 * own `templates/core` cannot be loaded: that is a packaging defect, never
 * reported as "up to date".
 *
 * @example
 * ```ts
 * import process from "node:process";
 * process.exitCode = runCheckUpdate({ targetDir: "/path/to/project" });
 * ```
 */
export function runCheckUpdate(
  options: CheckUpdateOptions,
  deps: CheckUpdateDeps = {},
): number {
  const { targetDir, baseVersion } = options;
  assertDirectory(targetDir);
  assertUpdatableOrigin(targetDir);

  const loaded = requireTemplateHistory(
    deps.history,
    "cannot check for an update",
  );
  const report = buildReport(targetDir, loaded, {
    runningVersion: deps.runningVersion ?? resolveCliVersion(),
    coreDir: deps.coreDir ?? installedCoreDir("cannot check for an update"),
    baseVersion,
    fetchBase: options.fetchBase,
    runNpm: deps.runNpm,
    preview: {
      classify: deps.classify ?? classifyProject,
      buildTheirs: deps.buildTheirs ?? buildTheirsTree,
      migrationsPath: deps.migrationsPath,
    },
  });
  const fetchBase = options.fetchBase === true;
  if (options.json === true) {
    console.log(
      checkUpdateJson(
        report,
        nextCommand(report, { targetDir, fetchBase }, (text) => text),
      ),
    );
  } else {
    const lines = renderCheckUpdate(report, {
      targetDir,
      fetchBase,
      verbose: options.verbose === true,
    });
    for (const line of lines) console.log(line);
  }
  return report.available ? UPDATE_AVAILABLE : UP_TO_DATE;
}

/**
 * The structured {@link CheckUpdateReport} {@link runCheckUpdate} renders:
 * resolves the base, diffs the history, inspects the packs, runs the
 * preview when the base is older than the CLI, and decides the verdict.
 * Prints nothing itself.
 */
function buildReport(
  targetDir: string,
  loaded: { history: TemplateHistory },
  settings: {
    readonly runningVersion: string;
    readonly coreDir: string;
    readonly baseVersion: string | undefined;
    readonly fetchBase: boolean | undefined;
    readonly runNpm: RunNpm | undefined;
    readonly preview: PreviewDeps;
  },
): CheckUpdateReport {
  const { history } = loaded;
  const { runningVersion, coreDir, baseVersion } = settings;
  const base = resolveUpdateBase({
    targetDir,
    history,
    runningVersion,
    baseVersion,
    coreDir,
  });
  const order = compareVersions(base.version, runningVersion);
  const coreUpToDate = order !== undefined && order >= 0;

  const ledger = readInstalledPacksLedger(targetDir);
  const diff = diffAgainstHistory({
    targetDir,
    history,
    baseVersion: base.version,
    coreDir,
    packsRoot: packsRootDir(),
    lock: base.lock,
    // A pack recorded at the running version itself has nothing to compare.
    ledger: ledger.entries.filter(
      ({ cliVersion }) =>
        compareVersions(cliVersion ?? base.version, runningVersion) !== 0,
    ),
    compareCore: !coreUpToDate,
  });
  const inspection = inspectPackInstallations(targetDir, undefined, {
    history: loaded,
    runningVersion,
  });

  // Only ledger packs are compared: one whose files show it installed
  // without a ledger entry has no recorded version, so it is a note.
  const unledgered = inspection.packs
    .filter(
      ({ name, status }) =>
        status.source === "detected" && !ledger.names.includes(name),
    )
    .flatMap(({ name, status }): ReportNote[] => {
      switch (status.status) {
        case "installed":
        case "partial": {
          const label = PACK_STATUS_LABELS[status.status];
          return [
            {
              kind: "pack-not-ledgered",
              subject: `${name} (${label})`,
              text: `pack "${name}" looks ${label}, but ${LEDGER_PATH} does not list it -- not compared`,
            },
          ];
        }
        case "undetermined":
          return [
            {
              kind: "pack-unclassified",
              subject: name,
              text: `pack "${name}" could not be classified -- not compared`,
            },
          ];
        // `outdated` and `damaged` are ledger-only verdicts, never `detected`.
        case "not-installed":
        case "outdated":
        case "damaged":
          return [];
        default: {
          const exhaustive: never = status.status;
          throw new Error(`unhandled pack status ${String(exhaustive)}`);
        }
      }
    });

  let changed = false;
  let changedUpstreamFiles = 0;
  let core: UpstreamCounts | undefined;
  if (hasChanges(diff.core)) {
    changed = true;
    changedUpstreamFiles += fileCount(diff.core);
    core = countsOf(diff.core);
  }
  const packs: CheckUpdateReport["upstream"]["packs"][number][] = [];
  for (const pack of diff.packs) {
    if (!hasChanges(pack) && !pack.manifestChanged) continue;
    changed = true;
    changedUpstreamFiles += fileCount(pack);
    packs.push({
      name: pack.name,
      ...countsOf(pack),
      manifestChanged: pack.manifestChanged,
    });
  }
  const tokens = base.lock?.tokens ?? buildTokens(projectNameOf(targetDir));
  const packVersions = ledgerPackVersions(ledger.entries);
  // Outside the preview's own error handling: a failed fetch is a usage
  // error, never a skipped preview.
  const fetchedBase = coreUpToDate
    ? undefined
    : fetchedBaseFor(
        {
          targetDir,
          lock: base.lock,
          history,
          baseVersion: base.version,
          ledgerPacks: ledger.names,
          tokens,
          ledgerPackVersions: packVersions,
        },
        {
          fetchBase: settings.fetchBase,
          explicitVersion: baseVersion !== undefined,
          runNpm: settings.runNpm,
        },
      );
  const preview: UpdatePreview = coreUpToDate
    ? { files: [], notes: [], skipped: 0, available: undefined }
    : updatePreview(
        targetDir,
        history,
        {
          lock: base.lock,
          baseVersion: base.version,
          runningVersion,
          coreDir,
          packNames: ledger.names,
          ledger: ledger.entries,
          packVersions,
          packDropped: ledgerPackDropped(ledger.entries),
          tokens,
          fetchedBase,
          outdatedPacks: inspection.packs.filter(
            ({ status }) =>
              status.source === "ledger" && status.status === "outdated",
          ).length,
        },
        settings.preview,
      );
  const notes: ReportNote[] = [
    ...base.notes,
    ...inspection.undetermined,
    ...ledger.undetermined,
    ...diff.notes,
    ...unledgered,
    ...preview.notes,
  ];
  const skipped = diff.notes.length + unledgered.length + preview.skipped;
  // The preview, when it ran, decides as --update would; otherwise any
  // upstream difference counts.
  const available = preview.available ?? changed;
  const verdict: CheckUpdateVerdict = available
    ? "update-available"
    : skipped > 0
      ? "up-to-date-skipped"
      : changed
        ? "up-to-date-upstream-changed"
        : "up-to-date";
  return {
    verdict,
    base: { version: base.version, source: base.source },
    cliVersion: runningVersion,
    upstream: { core, packs },
    files: preview.files,
    notes,
    skipped,
    changedUpstreamFiles,
    available,
  };
}
