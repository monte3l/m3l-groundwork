// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The lstat-gated project reads every module that inspects a project's own
 * files goes through: {@link projectEntry} says what sits at a path without
 * following a symlink, {@link describeEntry} words a refusal, and
 * {@link readProjectFile} reads only a plain file. Nothing here writes, and
 * nothing throws on the project's own files.
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { errnoCode, isAbsentError } from "./survey/internal/read-guard.js";

/**
 * What {@link projectEntry} found at a project path.
 *
 * @example
 * ```ts
 * const entry: EntryKind = { kind: "unreadable", code: "EACCES" };
 * ```
 */
export type EntryKind =
  | { readonly kind: "file" | "directory" | "symlink" | "other" | "absent" }
  | { readonly kind: "unreadable"; readonly code: string }
  | { readonly kind: "behind-symlink"; readonly dir: string };

/**
 * What sits at `rel` (a `/`-separated path relative to `targetDir`), by
 * `lstat`, never following a symlink: any failure but absence is
 * `unreadable`, and a directory component between `targetDir` (exclusive)
 * and the entry that is a symlink makes it `behind-symlink` without the
 * entry itself being looked at. The one gate every project read goes
 * through: nothing is read unless this answers `file`.
 * `targetDir` itself and its ancestors are not checked, and a component
 * swapped for a symlink after the check is not covered (the same residual
 * risk as adopt mode's guard).
 *
 * @example
 * ```ts
 * if (projectEntry("/path/to/project", ".groundwork/groundwork.lock.json").kind === "absent") {
 *   console.log("no lock yet");
 * }
 * ```
 */
export function projectEntry(targetDir: string, rel: string): EntryKind {
  const parts = rel.split("/");
  for (let depth = 1; depth < parts.length; depth++) {
    let isSymlink: boolean;
    let isDirectory: boolean;
    try {
      const stat = lstatSync(join(targetDir, ...parts.slice(0, depth)));
      isSymlink = stat.isSymbolicLink();
      isDirectory = stat.isDirectory();
    } catch {
      // A missing or uncheckable component: the entry's own lstat below
      // reports the same absence or errno, so nothing is lost here.
      break;
    }
    if (isSymlink) {
      return { kind: "behind-symlink", dir: parts.slice(0, depth).join("/") };
    }
    if (!isDirectory) break;
  }
  try {
    const stat = lstatSync(join(targetDir, ...parts));
    if (stat.isSymbolicLink()) return { kind: "symlink" };
    if (stat.isFile()) return { kind: "file" };
    if (stat.isDirectory()) return { kind: "directory" };
    return { kind: "other" };
  } catch (error) {
    if (isAbsentError(error)) return { kind: "absent" };
    return { kind: "unreadable", code: errnoCode(error) ?? "unknown error" };
  }
}

/**
 * One sentence naming `rel` and what {@link projectEntry} found there, e.g.
 * `x is a symlink -- not followed` -- the wording every refusal of a project
 * path that is not a plain file shares.
 *
 * @example
 * ```ts
 * import { describeEntry, projectEntry } from "./project-entry.js";
 *
 * const entry = projectEntry("/path/to/project", ".gitleaks.toml");
 * if (entry.kind !== "file") console.log(describeEntry(".gitleaks.toml", entry));
 * ```
 */
export function describeEntry(rel: string, entry: EntryKind): string {
  switch (entry.kind) {
    case "file":
      return `${rel} found`;
    case "directory":
      return `${rel} is a directory, not a file`;
    case "symlink":
      return `${rel} is a symlink -- not followed`;
    case "other":
      return `${rel} is not a regular file`;
    case "absent":
      return `${rel} is missing`;
    case "unreadable":
      return `${rel} could not be checked (${entry.code})`;
    case "behind-symlink":
      return `${rel} is behind a symlinked directory (${entry.dir}) -- not followed`;
    default: {
      const exhaustive: never = entry;
      throw new Error(`unhandled entry kind ${String(exhaustive)}`);
    }
  }
}

/**
 * A failed project read: a reason naming the path and at most an errno code.
 *
 * @example
 * ```ts
 * const failure: ReadFailure = { ok: false, reason: "package.json is missing" };
 * ```
 */
export interface ReadFailure {
  readonly ok: false;
  readonly reason: string;
}

/**
 * A project file's text, read only when {@link projectEntry} answers `file`
 * (never a symlink, never through a symlinked directory). Never throws:
 * every failure is a reason naming `rel` and at most an errno code.
 *
 * @example
 * ```ts
 * const read = readProjectFile("/path/to/project", "package.json");
 * if (!read.ok) console.log(read.reason); // e.g. "package.json is a symlink -- not followed"
 * ```
 */
export function readProjectFile(
  targetDir: string,
  rel: string,
): { readonly ok: true; readonly text: string } | ReadFailure {
  const entry = projectEntry(targetDir, rel);
  if (entry.kind !== "file") {
    return { ok: false, reason: describeEntry(rel, entry) };
  }
  try {
    return { ok: true, text: readFileSync(join(targetDir, rel), "utf8") };
  } catch (error) {
    return {
      ok: false,
      reason: `${rel} could not be read (${errnoCode(error) ?? "unknown error"})`,
    };
  }
}
