// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The "Coming in 2.0.0:" notices the 1.x CLI prints at the end of a
 * successful run: which apply for a run's facts ({@link v2Notices}), how the
 * block reads ({@link formatV2Notices}) and which lock entries are hook
 * copies a 2.0.0 upgrade removes ({@link lockOwnedHookCopies}). Pure: no I/O,
 * so the caller reads the lock and the Node version and prints the block.
 */
import type { Lock } from "./lock.js";

/**
 * Identifies one 2.0.0 notice.
 *
 * @example
 * ```ts
 * import type { V2NoticeId } from "./v2-notices.js";
 * const id: V2NoticeId = "node-22";
 * ```
 */
export type V2NoticeId = "customize-rename" | "hook-copies" | "node-22";

/**
 * One 2.0.0 notice: its id and the one-line text printed for it.
 *
 * @example
 * ```ts
 * import type { V2Notice } from "./v2-notices.js";
 * const notice: V2Notice = { id: "node-22", text: "Node 22 stays supported…" };
 * ```
 */
export interface V2Notice {
  /** Which notice this is. */
  readonly id: V2NoticeId;
  /** The text printed after the bullet. */
  readonly text: string;
}

/**
 * What a run did and where it ran, the facts {@link v2Notices} decides from.
 *
 * @example
 * ```ts
 * import type { V2NoticeFacts } from "./v2-notices.js";
 * const facts: V2NoticeFacts = {
 *   customize: true,
 *   installsHookCopies: false,
 *   lockOwnedHookCopies: 0,
 *   nodeVersion: process.versions.node,
 * };
 * ```
 */
export interface V2NoticeFacts {
  /** The run installs, stages or points the user at /customize. */
  readonly customize: boolean;
  /** The run writes or stages copies of the baseline's hooks (.claude/hooks/). */
  readonly installsHookCopies: boolean;
  /** How many hook copies the project's lock records (see {@link lockOwnedHookCopies}). */
  readonly lockOwnedHookCopies: number;
  /** The running Node version (`process.versions.node`), with or without a leading `v`. */
  readonly nodeVersion: string;
}

const HOOKS_PREFIX = ".claude/hooks/";

const CUSTOMIZE_TEXT =
  "/customize becomes /groundwork:customize: 2.0.0 ships it in the groundwork Claude Code plugin.";
const HOOK_TEXT =
  "2.0.0 stops installing copies of the guard hooks: the groundwork plugin runs them.";
const NODE_TEXT =
  "Node 22 stays supported until 30 April 2027, its end of life. Move to Node 24 or later before then.";

/**
 * The paths, sorted, of the lock's hook copies: entries under
 * `.claude/hooks/` that the baseline (`source` `"core"`) installed and the
 * project still has (`status` `"installed"`). Pack and skill files and kept,
 * declined or removed entries do not count.
 *
 * @example
 * ```ts
 * import { readLock } from "./lock.js";
 * import { lockOwnedHookCopies } from "./v2-notices.js";
 * const read = readLock("/path/to/project");
 * const count = "lock" in read ? lockOwnedHookCopies(read.lock).length : 0;
 * ```
 */
export function lockOwnedHookCopies(lock: Lock): string[] {
  return lock.files
    .filter(
      (file) =>
        file.path.startsWith(HOOKS_PREFIX) &&
        file.source === "core" &&
        file.status === "installed",
    )
    .map((file) => file.path)
    .sort();
}

/** The major of a Node version (`22.13.0` or `v22.13.0`), or undefined when unparseable. */
function nodeMajor(version: string): number | undefined {
  const match = /^v?(\d+)\./.exec(version);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * The 2.0.0 notices that apply to `facts`, in the order customize rename,
 * hook copies, Node 22. The hook notice names how many recorded copies an
 * upgrade removes only when the lock records some.
 *
 * @example
 * ```ts
 * import { v2Notices } from "./v2-notices.js";
 * const notices = v2Notices({
 *   customize: true,
 *   installsHookCopies: false,
 *   lockOwnedHookCopies: 2,
 *   nodeVersion: process.versions.node,
 * });
 * ```
 */
export function v2Notices(facts: V2NoticeFacts): V2Notice[] {
  const notices: V2Notice[] = [];
  if (facts.customize) {
    notices.push({ id: "customize-rename", text: CUSTOMIZE_TEXT });
  }
  const owned = facts.lockOwnedHookCopies;
  if (facts.installsHookCopies || owned > 0) {
    const files = owned === 1 ? "1 hook file" : `${String(owned)} hook files`;
    notices.push({
      id: "hook-copies",
      text:
        owned > 0
          ? `${HOOK_TEXT} Upgrading removes only the ${files} recorded in .groundwork/groundwork.lock.json; any other file under .claude/hooks/ stays.`
          : HOOK_TEXT,
    });
  }
  if (nodeMajor(facts.nodeVersion) === 22) {
    notices.push({ id: "node-22", text: NODE_TEXT });
  }
  return notices;
}

/**
 * The printable block for `notices`: `Coming in 2.0.0:` and one
 * `  - <text>` line per notice, joined with `\n` (no trailing newline), or
 * `undefined` when there is nothing to say.
 *
 * @example
 * ```ts
 * import { formatV2Notices, v2Notices } from "./v2-notices.js";
 * const block = formatV2Notices(
 *   v2Notices({
 *     customize: true,
 *     installsHookCopies: true,
 *     lockOwnedHookCopies: 0,
 *     nodeVersion: process.versions.node,
 *   }),
 * );
 * if (block !== undefined) console.warn(block);
 * ```
 */
export function formatV2Notices(
  notices: readonly V2Notice[],
): string | undefined {
  if (notices.length === 0) return undefined;
  return ["Coming in 2.0.0:", ...notices.map((n) => `  - ${n.text}`)].join(
    "\n",
  );
}
