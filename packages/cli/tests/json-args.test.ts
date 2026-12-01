// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--json` in `parseArgs`, `USAGE` and `main()`: valid only with
 * `--list-packs` or `--check-update`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, parseArgs } from "../src/main.js";
import { USAGE, CliUsageError } from "../src/usage.js";
import { runCheckUpdate } from "../src/check-update.js";

vi.mock("../src/check-update.js", () => ({ runCheckUpdate: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runCheckUpdate).mockReset();
});

const JSON_ERROR =
  "--json only applies to --list-packs or --check-update -- add one of them, or drop --json";

function usageError(argv: string[]): CliUsageError {
  let thrown: unknown;
  try {
    parseArgs(argv);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(CliUsageError);
  return thrown as CliUsageError;
}

describe("parseArgs: --json", () => {
  it("is off by default", () => {
    expect(parseArgs(["./proj"]).json).toBe(false);
    expect(parseArgs(["--list-packs"]).json).toBe(false);
    expect(parseArgs(["./proj", "--check-update"]).json).toBe(false);
  });

  it("is on with --check-update", () => {
    const options = parseArgs(["./proj", "--check-update", "--json"]);
    expect(options.json).toBe(true);
    expect(options.checkUpdate).toBe(true);
  });

  it.each([
    [["--list-packs", "--json"]],
    [["--json", "--list-packs"]],
    [["--list-packs", "./proj", "--json"]],
  ])("is on with --list-packs: %j", (argv) => {
    const options = parseArgs(argv);
    expect(options.json).toBe(true);
    expect(options.listPacks).toBe(true);
  });

  it.each([
    [["./proj", "--check-update", "--json", "--verbose"]],
    [["./proj", "--check-update", "--json", "--base-version", "1.4.0"]],
    [["./proj", "--check-update", "--json", "--fetch-base"]],
    [
      [
        "./proj",
        "--check-update",
        "--verbose",
        "--fetch-base",
        "--base-version",
        "1.4.0",
        "--json",
      ],
    ],
  ])("combines freely with the check-update flags: %j", (argv) => {
    expect(parseArgs(argv).json).toBe(true);
  });

  it.each([
    [["./proj", "--json"]],
    [["--json"]],
    [["./proj", "--update", "--json"]],
    [["./proj", "--add-pack", "quality", "--json"]],
    [["./proj", "--adopt", "--json"]],
    [["./proj", "--pack", "quality", "--json"]],
  ])("rejects --json without --list-packs or --check-update: %j", (argv) => {
    const error = usageError(argv);
    expect(error.message.split("\n")[0]).toBe(JSON_ERROR);
    expect(error.message).not.toContain(USAGE);
  });

  it("accepts --json with --help and --version", () => {
    expect(parseArgs(["--json", "--help"]).help).toBe(true);
    expect(parseArgs(["--json", "--version"]).version).toBe(true);
  });
});

describe("USAGE: --json", () => {
  it("documents --json in the Other group, before -h/--help", () => {
    const line =
      "  --json                  With --list-packs or --check-update: print one JSON document";
    const lines = USAGE.split("\n");
    const at = lines.indexOf(line);
    expect(at).toBeGreaterThan(lines.indexOf("Other"));
    expect(at).toBeLessThan(
      lines.findIndex((l) => l.startsWith("  -h, --help")),
    );
  });
});

describe("main(): --json", () => {
  it.each([["--help"], ["--version"]])(
    "still prints text with %s and never runs the check",
    (flag) => {
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      expect(main(["--json", flag])).toBeUndefined();
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0]?.[0])).not.toMatch(/^\s*\{/);
      expect(runCheckUpdate).not.toHaveBeenCalled();
    },
  );

  it.each([0, 3])(
    "passes json to runCheckUpdate and returns its exit code %i",
    (code) => {
      vi.mocked(runCheckUpdate).mockReturnValue(code);
      const result: unknown = main(["./proj", "--check-update", "--json"]);
      expect(result).toBe(code);
      expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).toMatchObject({
        json: true,
      });
    },
  );

  it("does not pass json: true without --json", () => {
    vi.mocked(runCheckUpdate).mockReturnValue(0);
    main(["./proj", "--check-update"]);
    expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).not.toMatchObject({
      json: true,
    });
  });
});
