// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The upgrade notes a successful run prints on stderr: what changed in
 * 2.0.0 for a project that still holds 1.x copies (the guard hooks and
 * `/customize` now come from the groundwork plugin; the decision gate moved
 * to the harness-extras pack), and Node 22's end of life. Pure: the caller
 * gathers the facts.
 */
import {
  CUSTOMIZE_COMMAND,
  MARKETPLACE_ADD_COMMAND,
  pluginInstallCommand,
} from "./groundwork-plugin.js";

/**
 * Which upgrade note this is.
 *
 * @example
 * ```ts
 * const id: UpgradeNoteId = "node-22";
 * ```
 */
export type UpgradeNoteId = "plugin" | "decision-gate" | "node-22";

/**
 * One upgrade note: its id and the text printed after its bullet.
 *
 * @example
 * ```ts
 * const note: UpgradeNote = { id: "node-22", text: "Node 22 stays supported ..." };
 * ```
 */
export interface UpgradeNote {
  readonly id: UpgradeNoteId;
  readonly text: string;
}

/**
 * What {@link upgradeNotes} decides from.
 *
 * @example
 * ```ts
 * const facts: UpgradeNoteFacts = {
 *   guardCopies: 8,
 *   skillCopy: true,
 *   pluginInstalled: false,
 *   decisionGate: false,
 *   nodeVersion: process.version,
 * };
 * ```
 */
export interface UpgradeNoteFacts {
  /** Guards the lock records as installed core files. */
  readonly guardCopies: number;
  /** The lock records the skill's SKILL.md as installed. */
  readonly skillCopy: boolean;
  /** `--plugin-installed` was given. */
  readonly pluginInstalled: boolean;
  /** The lock records the decision gate as an installed core file, and harness-extras is not in the ledger. */
  readonly decisionGate: boolean;
  /** The running Node version, with or without a leading `v`. */
  readonly nodeVersion: string;
}

const DECISION_GATE_TEXT =
  "the inject-decision-gate hook moved from the baseline to the harness-extras pack: an update removes an unedited copy, so run --add-pack harness-extras to keep it.";
const NODE_22_TEXT =
  "Node 22 stays supported until 30 April 2027, its end of life. Move to Node 24 or later before then.";

/** What the project keeps until the plugin is installed, as the plugin note words it. */
function keptCopies(guards: number, skill: boolean): string {
  const hooks =
    guards === 1
      ? "its guard hook copy"
      : `its ${String(guards)} guard hook copies`;
  if (guards === 0) return "its /customize copy";
  return skill ? `${hooks} and its /customize copy` : hooks;
}

/** The major version of `version` (`v22.13.0` or `22.13.0`), or `undefined`. */
function nodeMajor(version: string): number | undefined {
  const match = /^v?(\d+)\./u.exec(version);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * The upgrade notes that apply, in order `plugin`, `decision-gate`,
 * `node-22`: `plugin` when the project holds a guard or `/customize` copy
 * and `--plugin-installed` was not given; `decision-gate` when the lock
 * records the gate as a baseline copy and harness-extras is not installed;
 * `node-22` when Node's major version is 22.
 *
 * @example
 * ```ts
 * import { upgradeNotes } from "./upgrade-notes.js";
 *
 * const notes = upgradeNotes({ guardCopies: 0, skillCopy: false, pluginInstalled: false, decisionGate: false, nodeVersion: "v22.13.0" });
 * console.log(notes.map((note) => note.id)); // ["node-22"]
 * ```
 */
export function upgradeNotes(facts: UpgradeNoteFacts): UpgradeNote[] {
  const notes: UpgradeNote[] = [];
  if ((facts.guardCopies > 0 || facts.skillCopy) && !facts.pluginInstalled) {
    notes.push({
      id: "plugin",
      text: `the groundwork Claude Code plugin now runs the guard hooks and ships /customize as ${CUSTOMIZE_COMMAND}. This project keeps ${keptCopies(facts.guardCopies, facts.skillCopy)} until you install the plugin (${MARKETPLACE_ADD_COMMAND}, then ${pluginInstallCommand("project")}) and re-run with --update --plugin-installed.`,
    });
  }
  if (facts.decisionGate) {
    notes.push({ id: "decision-gate", text: DECISION_GATE_TEXT });
  }
  if (nodeMajor(facts.nodeVersion) === 22) {
    notes.push({ id: "node-22", text: NODE_22_TEXT });
  }
  return notes;
}

/**
 * The notes as one block, `Upgrade notes:` then `  - <text>` per note, or
 * `undefined` when there is none.
 *
 * @example
 * ```ts
 * import { formatUpgradeNotes, upgradeNotes } from "./upgrade-notes.js";
 *
 * const block = formatUpgradeNotes(upgradeNotes(facts));
 * if (block !== undefined) console.error(block);
 * ```
 */
export function formatUpgradeNotes(
  notes: readonly UpgradeNote[],
): string | undefined {
  if (notes.length === 0) return undefined;
  return ["Upgrade notes:", ...notes.map((note) => `  - ${note.text}`)].join(
    "\n",
  );
}
