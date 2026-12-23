// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The CLI's usage text and its usage-error class, in a module of their own so
 * both `main.ts` (argument parsing, mode routing) and `add-pack.ts` (the
 * `--add-pack` run) can throw a usage error without importing each other.
 * `main.ts` re-exports {@link CliUsageError}.
 */

/**
 * What `--help` prints: a one-line description, the synopsis, the flags
 * grouped by task, a few examples and the exit codes. A usage error does not
 * carry it -- the CLI's fatal handler follows a usage error's report with
 * a pointer to `--help` instead.
 *
 * @example
 * ```ts
 * import { USAGE } from "./usage.js";
 * console.log(USAGE);
 * ```
 */
export const USAGE: string = [
  "m3l-groundwork -- bootstrap or adopt a TypeScript + Claude Code project",
  "",
  "usage: m3l-groundwork <target-dir> [options]",
  "",
  "Create or adopt",
  "  (the mode is detected from the target directory)",
  "  --name <project-name>   Project name (default: the directory's name; with --add-pack, package.json's name)",
  "  --pack <name>           Add an optional pack (fresh mode; repeatable)",
  "  --skip-install          Skip the final `pnpm install` (fresh mode)",
  "  --force                 Overwrite a non-empty target directory (fresh mode)",
  "  --adopt                 Survey an existing project instead; never overwrites project files",
  "  --fresh                 Bootstrap even if the directory looks like a project",
  "",
  "Packs",
  "  --list-packs [<dir>]    List the available packs; with a directory, show which the project has",
  "  --add-pack <name>       Stage a pack into an existing project for /groundwork:customize add-pack (repeatable)",
  "  --reinstall             With --add-pack: stage a pack the project already has",
  "  --register-pack <name>  Record a pack whose files are already in the project, writing only the ledger (repeatable)",
  "",
  "Updates",
  "  --check-update          Is the project behind this CLI's templates? (read-only; exit 3 = yes)",
  "  --update                Stage an update under .groundwork/update/ for /groundwork:customize update",
  "  --plugin-installed      With --update: you installed the groundwork plugin, so also remove the unedited guard hooks and /customize copy it replaces",
  "  --record-update         Record an update /groundwork:customize update applied: writes the lock, ledger and base under .groundwork/",
  "  --kept, --skipped <path>  With --record-update: a file the owner kept unchanged, or skipped after it changed (repeatable)",
  "  --base-version <x.y.z>  With --check-update or --update: compare against this release",
  "  --fetch-base            With --check-update or --update: download the base release (needs npm)",
  "  --verbose               With --check-update: list every file and every note subject",
  "",
  "Other",
  "  --json                  With --list-packs or --check-update: print one JSON document",
  "  -h, --help              Print this message",
  "  -v, --version           Print the CLI's version",
  "",
  "Examples",
  "  npx @monte3l/groundwork my-app                  new project",
  "  npx @monte3l/groundwork ./existing --adopt      survey an existing project",
  "  npx @monte3l/groundwork --list-packs            see the available packs",
  "  npx @monte3l/groundwork . --check-update        is this project behind?",
  "",
  "Exit codes: 0 ok, 1 runtime error, 2 bad usage, 3 update available (--check-update)",
].join("\n");

/**
 * Thrown for a bad invocation (unknown flag, missing target dir, missing flag
 * value, contradictory mode flags) -- distinguished from a runtime error so the
 * CLI exits 2, not 1.
 *
 * @example
 * ```sh
 * npx @monte3l/groundwork ./my-app --bogus
 * # stderr: unrecognized option: --bogus
 * #         Run 'm3l-groundwork --help' for usage.
 * echo $? # 2 -- a runtime failure exits 1 instead
 * ```
 */
export class CliUsageError extends Error {
  override readonly name = "CliUsageError";
}
