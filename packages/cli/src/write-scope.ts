// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { resolve } from "node:path";
import {
  isLexicallyContained,
  isPathContained,
  isRealPathContained,
} from "./emit.js";
import { resolveRealPath } from "./fs-guard.js";

/** The one directory adopt mode and `--update` write under, relative to the project root. */
const GROUNDWORK_DIR = ".groundwork";

/**
 * Adopt mode's write-scope invariant (docs/assurance-case.md's trust
 * boundary around the adopted project): every path it writes resolves under
 * `<targetDir>/.groundwork/` -- never a project file, and never a copy of
 * the `/customize` skill, which the groundwork plugin ships. `paths` may be
 * absolute or relative to `targetDir`. Containment is
 * {@link isPathContained}'s, so a sibling that merely shares the root's name
 * as a prefix (`.groundwork-evil/`) is rejected. The lexical check is
 * followed by a real-path one: `targetDir` is resolved first, and each path,
 * with its symlinks resolved, must lie under that real directory's
 * `.groundwork/`, so a `.groundwork` that is a symlink out of the project is
 * refused. A path that cannot be resolved safely (a dangling link, a loop) is
 * refused too. The writers still refuse a symlinked component themselves
 * (`fs-guard.ts`); this is the second, independent check.
 *
 * @throws `AssertionError` (from `node:assert/strict`) naming the first path
 * outside `.groundwork/`.
 *
 * @example
 * ```ts
 * import { assertAdoptWriteScope } from "./write-scope.js";
 *
 * assertAdoptWriteScope("/work/app", [".groundwork/inventory.json"]); // ok
 * assertAdoptWriteScope("/work/app", ["/work/app/package.json"]); // throws
 * ```
 */
export function assertAdoptWriteScope(
  targetDir: string,
  paths: readonly string[],
): void {
  const allowedRoot = resolve(targetDir, GROUNDWORK_DIR);
  const realBase = resolveRealPath(targetDir);
  const realRoot =
    realBase === undefined ? undefined : resolve(realBase, GROUNDWORK_DIR);
  for (const path of paths) {
    const resolved = resolve(targetDir, path);
    const lexical = isLexicallyContained(resolved, allowedRoot);
    const real =
      realRoot !== undefined && isRealPathContained(resolved, realRoot);
    assert.ok(
      lexical && real,
      lexical
        ? `adopt mode wrote outside its scope: ${resolved} (a symlink on its path leads outside the project, or the path cannot be resolved)`
        : `adopt mode wrote outside its scope: ${resolved}`,
    );
  }
}

/**
 * `--update`'s write-scope invariant: every path it writes resolves under
 * `<targetDir>/.groundwork/update/` -- never a project file, the lock beside
 * it, adopt's inventory or add-pack's staging. `paths` may be absolute or
 * relative to `targetDir`; containment is {@link isPathContained}'s, so a
 * look-alike `.groundwork/update-evil/` is rejected. Lexical only: symlinked
 * components are refused by the writer itself (`fs-guard.ts`).
 *
 * @throws `AssertionError` (from `node:assert/strict`) naming the first path
 * outside the scope.
 *
 * @example
 * ```ts
 * import { assertUpdateWriteScope } from "./write-scope.js";
 *
 * assertUpdateWriteScope("/work/app", [".groundwork/update/plan.json"]); // ok
 * assertUpdateWriteScope("/work/app", ["package.json"]); // throws
 * ```
 */
export function assertUpdateWriteScope(
  targetDir: string,
  paths: readonly string[],
): void {
  const root = resolve(targetDir, GROUNDWORK_DIR, "update");
  for (const path of paths) {
    const resolved = resolve(targetDir, path);
    assert.ok(
      isPathContained(resolved, root),
      isLexicallyContained(resolved, root)
        ? `update mode wrote outside its scope: ${resolved} (a symlink on its path leads outside it, or the path cannot be resolved)`
        : `update mode wrote outside its scope: ${resolved}`,
    );
  }
}
