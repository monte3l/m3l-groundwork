// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--plugin-installed` in `parseArgs`, `USAGE` and `main()`: a boolean flag,
 * option `pluginInstalled`, valid only with `--update`, and passed on to
 * `runUpdate`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, parseArgs } from "../src/main.js";
import { USAGE, CliUsageError } from "../src/usage.js";
import { runUpdate } from "../src/update.js";

vi.mock("../src/update.js", () => ({ runUpdate: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runUpdate).mockReset();
});

const ONLY_WITH_UPDATE =
  "--plugin-installed only applies to --update -- add it, or drop --plugin-installed";

function refusal(argv: string[]): unknown {
  try {
    parseArgs(argv);
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("parseArgs: --plugin-installed", () => {
  it("is off by default", () => {
    expect(parseArgs(["./proj"]).pluginInstalled).toBe(false);
    expect(parseArgs(["./proj", "--update"]).pluginInstalled).toBe(false);
  });

  it("is on with --update, in either order", () => {
    expect(
      parseArgs(["./proj", "--update", "--plugin-installed"]),
    ).toMatchObject({ update: true, pluginInstalled: true });
    expect(
      parseArgs(["--plugin-installed", "--update", "./proj"]),
    ).toMatchObject({ update: true, pluginInstalled: true });
  });

  it("does not take a value: the next argument stays a positional", () => {
    const options = parseArgs(["--update", "--plugin-installed", "./proj"]);
    expect(options.targetDir).toMatch(/proj$/);
  });

  it("combines with --base-version and --fetch-base", () => {
    const options = parseArgs([
      "./proj",
      "--update",
      "--plugin-installed",
      "--base-version",
      "1.4.0",
      "--fetch-base",
    ]);
    expect(options).toMatchObject({
      pluginInstalled: true,
      baseVersion: "1.4.0",
      fetchBase: true,
    });
  });

  it.each([
    ["nothing else", []],
    ["--check-update", ["--check-update"]],
    ["--record-update", ["--record-update"]],
    ["--add-pack", ["--add-pack", "quality"]],
    ["--adopt", ["--adopt"]],
    ["--fresh", ["--fresh"]],
    ["--list-packs", ["--list-packs"]],
    ["--pack", ["--pack", "quality"]],
  ])("refuses --plugin-installed with %s", (_label, others) => {
    const thrown = refusal(["./proj", ...others, "--plugin-installed"]);
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as CliUsageError).message).toBe(ONLY_WITH_UPDATE);
  });

  it("refuses --plugin-installed with --record-update before the generic conflict wording, naming it in the message", () => {
    const thrown = refusal(["./proj", "--record-update", "--plugin-installed"]);
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as CliUsageError).message).toContain("--plugin-installed");
  });

  it("refuses it before running anything through main()", () => {
    expect(() => main(["./proj", "--plugin-installed"])).toThrowError(
      CliUsageError,
    );
    expect(runUpdate).not.toHaveBeenCalled();
  });
});

describe("USAGE", () => {
  it("documents --plugin-installed under Updates, after --update", () => {
    const line =
      "  --plugin-installed      With --update: you installed the groundwork plugin, so also remove the unedited guard hooks and /customize copy it replaces";
    expect(USAGE).toContain(line);
    expect(USAGE.indexOf(line)).toBeGreaterThan(USAGE.indexOf("  --update "));
  });
});

describe("main() with --update --plugin-installed", () => {
  it("passes pluginInstalled: true to runUpdate and returns its exit code", () => {
    vi.mocked(runUpdate).mockReturnValue(0);
    const result: unknown = main(["./proj", "--update", "--plugin-installed"]);
    expect(result).toBe(0);
    expect(runUpdate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runUpdate).mock.calls[0]?.[0]).toMatchObject({
      targetDir: expect.stringMatching(/proj$/) as unknown,
      pluginInstalled: true,
    });
  });

  it("passes pluginInstalled: false when the flag is absent", () => {
    vi.mocked(runUpdate).mockReturnValue(0);
    main(["./proj", "--update"]);
    expect(vi.mocked(runUpdate).mock.calls[0]?.[0]).toMatchObject({
      pluginInstalled: false,
    });
  });

  it("keeps the other update options alongside it", () => {
    vi.mocked(runUpdate).mockReturnValue(0);
    main([
      "./proj",
      "--update",
      "--plugin-installed",
      "--fetch-base",
      "--base-version",
      "1.4.0",
    ]);
    expect(vi.mocked(runUpdate).mock.calls[0]?.[0]).toMatchObject({
      pluginInstalled: true,
      fetchBase: true,
      baseVersion: "1.4.0",
    });
  });
});
