// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--check-update` / `--base-version` in `parseArgs`, `USAGE` and `main()`'s
 * return value (the exit code to set, `undefined` to leave it).
 * `CliOptions` gains `checkUpdate: boolean` and `baseVersion: string |
 * undefined`.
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

describe("parseArgs: --check-update", () => {
  it("parses the flag with a target", () => {
    const options = parseArgs(["./proj", "--check-update"]);
    expect(options.checkUpdate).toBe(true);
    expect(options.baseVersion).toBeUndefined();
    expect(options.targetDir).toMatch(/proj$/);
  });

  it("is off by default", () => {
    expect(parseArgs(["./proj"]).checkUpdate).toBe(false);
  });

  it("parses --base-version x.y.z", () => {
    expect(
      parseArgs(["./proj", "--check-update", "--base-version", "1.4.0"])
        .baseVersion,
    ).toBe("1.4.0");
  });

  it("needs a target directory", () => {
    expect(() => parseArgs(["--check-update"])).toThrowError(CliUsageError);
  });

  it.each([
    ["--pack", "quality"],
    ["--add-pack", "quality"],
    ["--reinstall"],
    ["--adopt"],
    ["--fresh"],
    ["--force"],
    ["--skip-install"],
    ["--list-packs"],
    ["--name", "acme"],
  ])("rejects --check-update combined with %s", (...conflict) => {
    let thrown: unknown;
    try {
      parseArgs(["./proj", "--check-update", ...conflict]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as CliUsageError).message).toContain(conflict[0]);
    expect((thrown as CliUsageError).message).toContain("--check-update");
    expect((thrown as CliUsageError).message).not.toContain(USAGE);
    expect((thrown as CliUsageError).message).not.toContain(
      "usage: m3l-groundwork",
    );
  });

  it("rejects --base-version without --check-update", () => {
    expect(() => parseArgs(["./proj", "--base-version", "1.4.0"])).toThrowError(
      CliUsageError,
    );
  });

  it("rejects --base-version with no value", () => {
    expect(() =>
      parseArgs(["./proj", "--check-update", "--base-version"]),
    ).toThrowError(/requires a value/);
  });

  it.each(["1.4", "v1.4.0", "1.4.0-beta.1", "latest", "1.4.0.1", ""])(
    "rejects the malformed --base-version %j",
    (value) => {
      expect(() =>
        parseArgs(["./proj", "--check-update", "--base-version", value]),
      ).toThrowError(CliUsageError);
    },
  );
});

describe("USAGE", () => {
  it("documents both flags", () => {
    expect(USAGE).toContain("--check-update");
    expect(USAGE).toContain("--base-version");
  });
});

describe("main() return value", () => {
  it.each([0, 3])("returns runCheckUpdate's exit code %i", (code) => {
    vi.mocked(runCheckUpdate).mockReturnValue(code);
    const result: unknown = main(["./proj", "--check-update"]);
    expect(result).toBe(code);
    expect(runCheckUpdate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).toMatchObject({
      targetDir: expect.stringMatching(/proj$/) as unknown,
    });
  });

  it("passes --base-version through to runCheckUpdate", () => {
    vi.mocked(runCheckUpdate).mockReturnValue(0);
    main(["./proj", "--check-update", "--base-version", "1.4.0"]);
    expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).toMatchObject({
      baseVersion: "1.4.0",
    });
  });

  it("returns undefined for --help and never runs the check", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result: unknown = main(["--help"]);
    expect(result).toBeUndefined();
    expect(runCheckUpdate).not.toHaveBeenCalled();
  });

  it("returns undefined for --version", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result: unknown = main(["--version"]);
    expect(result).toBeUndefined();
  });
});

describe("main() with --check-update --fetch-base", () => {
  it("passes fetchBase to runCheckUpdate and keeps --base-version", () => {
    vi.mocked(runCheckUpdate).mockReturnValue(3);
    const result: unknown = main([
      "./proj",
      "--check-update",
      "--fetch-base",
      "--base-version",
      "1.4.0",
    ]);
    expect(result).toBe(3);
    expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).toMatchObject({
      baseVersion: "1.4.0",
      fetchBase: true,
    });
  });

  it("passes fetchBase: false when the flag is absent", () => {
    vi.mocked(runCheckUpdate).mockReturnValue(0);
    main(["./proj", "--check-update"]);
    expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).toMatchObject({
      fetchBase: false,
    });
  });

  it("refuses --fetch-base alone before running the check", () => {
    expect(() => main(["./proj", "--fetch-base"])).toThrowError(CliUsageError);
    expect(() => main(["./proj", "--fetch-base"])).not.toThrowError(
      /usage: m3l-groundwork/,
    );
    expect(runCheckUpdate).not.toHaveBeenCalled();
  });

  it("documents --fetch-base in USAGE", () => {
    expect(USAGE).toContain("--fetch-base");
  });
});

describe("parseArgs: --verbose", () => {
  it("is off by default", () => {
    expect(parseArgs(["./proj", "--check-update"]).verbose).toBe(false);
    expect(parseArgs(["./proj"]).verbose).toBe(false);
  });

  it("is accepted with --check-update", () => {
    expect(parseArgs(["./proj", "--check-update", "--verbose"]).verbose).toBe(
      true,
    );
  });

  it("does not conflict with --base-version or --fetch-base", () => {
    const options = parseArgs([
      "./proj",
      "--check-update",
      "--verbose",
      "--base-version",
      "1.4.0",
      "--fetch-base",
    ]);
    expect(options).toMatchObject({
      verbose: true,
      baseVersion: "1.4.0",
      fetchBase: true,
    });
  });

  it.each([
    ["alone", ["./proj", "--verbose"]],
    ["with --update", ["./proj", "--update", "--verbose"]],
    ["with --list-packs", ["--list-packs", "--verbose"]],
  ])("rejects --verbose %s with the one-line usage error", (_name, argv) => {
    let thrown: unknown;
    try {
      parseArgs(argv);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as CliUsageError).message.split("\n")[0]).toBe(
      "--verbose only applies to --check-update -- add it, or drop --verbose",
    );
  });

  it("passes verbose through to runCheckUpdate", () => {
    vi.mocked(runCheckUpdate).mockReturnValue(0);
    main(["./proj", "--check-update", "--verbose"]);
    expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).toMatchObject({
      verbose: true,
    });
  });

  it("passes verbose: false when the flag is absent", () => {
    vi.mocked(runCheckUpdate).mockReturnValue(0);
    main(["./proj", "--check-update"]);
    expect(vi.mocked(runCheckUpdate).mock.calls[0]?.[0]).toMatchObject({
      verbose: false,
    });
  });

  it("documents --verbose in the Updates group of USAGE", () => {
    expect(USAGE).toContain(
      "  --verbose               With --check-update: list every file and every note subject",
    );
    const lines = USAGE.split("\n");
    const updates = lines.indexOf("Updates");
    const other = lines.indexOf("Other");
    const at = lines.findIndex((l) => l.startsWith("  --verbose"));
    expect(at).toBeGreaterThan(updates);
    expect(at).toBeLessThan(other);
  });
});
