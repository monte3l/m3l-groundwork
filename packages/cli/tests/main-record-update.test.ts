// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--record-update`, `--kept <path>` and `--skipped <path>` in `parseArgs`,
 * `USAGE` and `main()`: `CliOptions` gains `recordUpdate: boolean`,
 * `kept: string[]` and `skipped: string[]` (repeatable, in order,
 * de-duplicated); `--kept`/`--skipped` need `--record-update`;
 * `--record-update` refuses every mode and pack flag; `main()` runs
 * `runRecordUpdate` and returns its exit code.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, parseArgs } from "../src/main.js";
import { USAGE, CliUsageError } from "../src/usage.js";
import { runRecordUpdate } from "../src/record-update.js";

vi.mock("../src/record-update.js", () => ({ runRecordUpdate: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runRecordUpdate).mockReset();
});

describe("parseArgs: --record-update", () => {
  it("parses the flag with a target, off by default, with empty lists", () => {
    const on = parseArgs(["./proj", "--record-update"]);
    expect(on.recordUpdate).toBe(true);
    expect(on.kept).toEqual([]);
    expect(on.skipped).toEqual([]);
    const off = parseArgs(["./proj"]);
    expect(off.recordUpdate).toBe(false);
    expect(off.kept).toEqual([]);
    expect(off.skipped).toEqual([]);
  });

  it("needs a target directory", () => {
    expect(() => parseArgs(["--record-update"])).toThrowError(CliUsageError);
    expect(() => parseArgs(["--record-update"])).toThrowError(
      /^missing <target-dir>$/,
    );
  });

  it("collects repeated --kept and --skipped values in order, de-duplicated", () => {
    const options = parseArgs([
      "./proj",
      "--record-update",
      "--kept",
      "b.txt",
      "--skipped",
      "z.txt",
      "--kept",
      "a.txt",
      "--kept",
      "b.txt",
      "--skipped",
      "y.txt",
    ]);
    expect(options.kept).toEqual(["b.txt", "a.txt"]);
    expect(options.skipped).toEqual(["z.txt", "y.txt"]);
  });

  it.each([
    ["--kept", "a.txt"],
    ["--skipped", "a.txt"],
  ])("rejects %s without --record-update", (...flag) => {
    let thrown: unknown;
    try {
      parseArgs(["./proj", ...flag]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as CliUsageError).message).toContain(flag[0]);
  });

  it.each([["--kept"], ["--skipped"]])("rejects %s with no value", (flag) => {
    expect(() => parseArgs(["./proj", "--record-update", flag])).toThrowError(
      CliUsageError,
    );
  });

  it.each([
    ["--update"],
    ["--check-update"],
    ["--add-pack", "quality"],
    ["--register-pack", "quality"],
    ["--pack", "quality"],
    ["--list-packs"],
    ["--adopt"],
    ["--fresh"],
    ["--force"],
    ["--base-version", "1.4.0"],
    ["--fetch-base"],
    ["--json"],
    ["--reinstall"],
    ["--skip-install"],
    ["--name", "acme"],
    ["--verbose"],
  ])(
    "rejects --record-update combined with %s, naming both flags",
    (...conflict) => {
      let thrown: unknown;
      try {
        parseArgs(["./proj", "--record-update", ...conflict]);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CliUsageError);
      expect((thrown as CliUsageError).message).toContain(conflict[0]);
      expect((thrown as CliUsageError).message).toContain("--record-update");
    },
  );
});

describe("USAGE", () => {
  it("documents the three flags in the Updates group, after --update", () => {
    expect(USAGE).toContain(
      "  --record-update         Record an update /groundwork:customize update applied: writes the lock, ledger and base under .groundwork/",
    );
    expect(USAGE).toContain(
      "  --kept, --skipped <path>  With --record-update: a file the owner kept unchanged, or skipped after it changed (repeatable)",
    );
    expect(USAGE.indexOf("--record-update")).toBeGreaterThan(
      USAGE.indexOf("  --update"),
    );
  });
});

describe("main() with --record-update", () => {
  it("runs runRecordUpdate with the target, kept and skipped, returning its exit code", () => {
    vi.mocked(runRecordUpdate).mockReturnValue(0);
    const result: unknown = main([
      "./proj",
      "--record-update",
      "--kept",
      "a.txt",
      "--skipped",
      "b.txt",
    ]);
    expect(result).toBe(0);
    expect(runRecordUpdate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runRecordUpdate).mock.calls[0]?.[0]).toMatchObject({
      targetDir: expect.stringMatching(/proj$/) as unknown,
      kept: ["a.txt"],
      skipped: ["b.txt"],
    });
  });

  it("does not run it for --help", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    main(["--help"]);
    expect(runRecordUpdate).not.toHaveBeenCalled();
  });

  it("refuses a conflicting flag before running anything", () => {
    expect(() => main(["./proj", "--record-update", "--update"])).toThrowError(
      CliUsageError,
    );
    expect(runRecordUpdate).not.toHaveBeenCalled();
  });

  it("propagates a refusal from runRecordUpdate", () => {
    vi.mocked(runRecordUpdate).mockImplementation(() => {
      throw new CliUsageError("refused");
    });
    expect(() => main(["./proj", "--record-update"])).toThrowError(
      CliUsageError,
    );
  });
});
