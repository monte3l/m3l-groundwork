// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The upgrade notes the CLI prints on stderr: which apply for a set of facts
 * (`upgradeNotes`) and how the block is formatted (`formatUpgradeNotes`).
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { formatUpgradeNotes, upgradeNotes } from "../src/upgrade-notes.js";
import type {
  UpgradeNote,
  UpgradeNoteFacts,
  UpgradeNoteId,
} from "../src/upgrade-notes.js";

const INSTALL =
  "(claude plugin marketplace add monte3l/m3l-plugins, then claude plugin install groundwork@monte3l --scope project) and re-run with --update --plugin-installed.";
const pluginText = (keeps: string): string =>
  `the groundwork Claude Code plugin now runs the guard hooks and ships /customize as /groundwork:customize. This project keeps ${keeps} until you install the plugin ${INSTALL}`;
const DECISION_GATE_TEXT =
  "the inject-decision-gate hook moved from the baseline to the harness-extras pack: an update removes an unedited copy, so run --add-pack harness-extras to keep it.";
const NODE_TEXT =
  "Node 22 stays supported until 30 April 2027, its end of life. Move to Node 24 or later before then.";

const QUIET: UpgradeNoteFacts = {
  guardCopies: 0,
  skillCopy: false,
  pluginInstalled: false,
  decisionGate: false,
  nodeVersion: "24.1.0",
};

function notes(facts: Partial<UpgradeNoteFacts>): UpgradeNote[] {
  return upgradeNotes({ ...QUIET, ...facts });
}

function ids(facts: Partial<UpgradeNoteFacts>): UpgradeNoteId[] {
  return notes(facts).map((note) => note.id);
}

describe("upgradeNotes", () => {
  it("returns nothing for a project with no copies, no gate and a current Node", () => {
    expect(notes({})).toEqual([]);
  });

  describe("plugin", () => {
    it.each([
      [9, false, "its 9 guard hook copies"],
      [1, false, "its guard hook copy"],
      [0, true, "its /customize copy"],
      [9, true, "its 9 guard hook copies and its /customize copy"],
      [1, true, "its guard hook copy and its /customize copy"],
    ])(
      "with %i guard copies and skillCopy %s says it keeps %s",
      (guardCopies, skillCopy, keeps) => {
        expect(notes({ guardCopies, skillCopy })).toEqual([
          { id: "plugin", text: pluginText(keeps) },
        ]);
      },
    );

    it.each([
      [3, false],
      [0, true],
      [3, true],
    ])(
      "is silent once --plugin-installed was given (guards %i, skill %s)",
      (guardCopies, skillCopy) => {
        expect(ids({ guardCopies, skillCopy, pluginInstalled: true })).toEqual(
          [],
        );
      },
    );

    it("is silent when the lock records neither a guard nor the skill", () => {
      expect(ids({ guardCopies: 0, skillCopy: false })).not.toContain("plugin");
    });
  });

  describe("decision-gate", () => {
    it("says the gate moved to the harness-extras pack", () => {
      expect(notes({ decisionGate: true })).toEqual([
        { id: "decision-gate", text: DECISION_GATE_TEXT },
      ]);
    });

    it("is silent without the fact", () => {
      expect(ids({ decisionGate: false })).toEqual([]);
    });

    it("does not depend on --plugin-installed", () => {
      expect(ids({ decisionGate: true, pluginInstalled: true })).toEqual([
        "decision-gate",
      ]);
    });
  });

  describe("node-22", () => {
    it.each(["22.0.0", "22.13.0", "22.99.1", "v22.13.0"])(
      "says Node 22's end of life for %s",
      (nodeVersion) => {
        expect(notes({ nodeVersion })).toEqual([
          { id: "node-22", text: NODE_TEXT },
        ]);
      },
    );

    it.each(["20.18.0", "21.7.0", "23.1.0", "24.1.0", "26.0.0", "v24.1.0"])(
      "is silent for %s",
      (nodeVersion) => {
        expect(ids({ nodeVersion })).toEqual([]);
      },
    );

    it("is silent for a version string it cannot read", () => {
      expect(ids({ nodeVersion: "not-a-version" })).toEqual([]);
    });

    it("does not mistake 122 or 220 for 22", () => {
      expect(ids({ nodeVersion: "122.0.0" })).toEqual([]);
      expect(ids({ nodeVersion: "220.0.0" })).toEqual([]);
    });
  });

  it("orders every note plugin, decision-gate, node-22", () => {
    expect(
      ids({
        guardCopies: 2,
        skillCopy: true,
        decisionGate: true,
        nodeVersion: "22.13.0",
      }),
    ).toEqual(["plugin", "decision-gate", "node-22"]);
  });

  it("keeps decision-gate before node-22 when the plugin note is silent", () => {
    expect(
      ids({
        decisionGate: true,
        nodeVersion: "22.13.0",
        pluginInstalled: true,
      }),
    ).toEqual(["decision-gate", "node-22"]);
  });

  it("has the facts and ids as its contract", () => {
    expectTypeOf<UpgradeNoteId>().toEqualTypeOf<
      "plugin" | "decision-gate" | "node-22"
    >();
    expectTypeOf<UpgradeNoteFacts>().toMatchTypeOf<{
      readonly guardCopies: number;
      readonly skillCopy: boolean;
      readonly pluginInstalled: boolean;
      readonly decisionGate: boolean;
      readonly nodeVersion: string;
    }>();
    expectTypeOf(upgradeNotes).returns.toEqualTypeOf<UpgradeNote[]>();
  });
});

describe("formatUpgradeNotes", () => {
  it("returns undefined when there is nothing to say", () => {
    expect(formatUpgradeNotes([])).toBeUndefined();
  });

  it("prints the heading, then one two-space-indented dash line per note", () => {
    expect(
      formatUpgradeNotes([
        { id: "decision-gate", text: DECISION_GATE_TEXT },
        { id: "node-22", text: NODE_TEXT },
      ]),
    ).toBe(`Upgrade notes:\n  - ${DECISION_GATE_TEXT}\n  - ${NODE_TEXT}`);
  });

  it("formats exactly what upgradeNotes returned, in its order", () => {
    const block = formatUpgradeNotes(
      notes({
        guardCopies: 1,
        skillCopy: false,
        decisionGate: true,
        nodeVersion: "22.13.0",
      }),
    );
    expect(block).toBe(
      [
        "Upgrade notes:",
        `  - ${pluginText("its guard hook copy")}`,
        `  - ${DECISION_GATE_TEXT}`,
        `  - ${NODE_TEXT}`,
      ].join("\n"),
    );
  });
});
