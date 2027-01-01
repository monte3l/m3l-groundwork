// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The shape of `USAGE` (grouped by task, short, every flag named, no repo
 * internals) and the guarantee that a usage error is one short message: no
 * `CliUsageError` carries the usage text, which is `--help`'s job. A bare
 * invocation says `missing <target-dir>`, nothing more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/main.js";
import { CliUsageError, USAGE } from "../src/usage.js";

describe("USAGE", () => {
  it("opens with a one-line description, then the synopsis line", () => {
    const lines = USAGE.split("\n");
    expect(lines[0]).not.toBe("");
    expect(lines[0]).not.toMatch(/^usage:/);
    expect(lines).toContain("usage: m3l-groundwork <target-dir> [options]");
    expect(
      lines.indexOf("usage: m3l-groundwork <target-dir> [options]"),
    ).toBeLessThanOrEqual(3);
  });

  it.each(["Create or adopt", "Packs", "Updates", "Other", "Examples"])(
    "has a %s section heading",
    (heading) => {
      expect(USAGE).toMatch(new RegExp(`^${heading}:?\\s*$`, "m"));
    },
  );

  it("orders the sections as Create or adopt, Packs, Updates, Other, Examples, then the exit codes", () => {
    const at = (needle: RegExp): number => USAGE.search(needle);
    const positions = [
      at(/^Create or adopt/m),
      at(/^Packs/m),
      at(/^Updates/m),
      at(/^Other/m),
      at(/^Examples/m),
      at(/^Exit codes:/m),
    ];
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("ends with a single 'Exit codes:' line naming 0, 1, 2 and 3", () => {
    const lines = USAGE.trimEnd().split("\n");
    const last = lines.at(-1) ?? "";
    expect(last).toMatch(/^Exit codes:/);
    for (const code of ["0", "1", "2", "3"]) {
      expect(last).toMatch(new RegExp(`\\b${code}\\b`));
    }
  });

  it.each([
    "--name",
    "--pack",
    "--skip-install",
    "--force",
    "--adopt",
    "--fresh",
    "--list-packs",
    "--add-pack",
    "--reinstall",
    "--check-update",
    "--update",
    "--plugin-installed",
    "--base-version",
    "--fetch-base",
    "--help",
    "-h",
    "--version",
    "-v",
  ])("mentions %s", (flag) => {
    expect(USAGE).toContain(flag);
  });

  it("documents --plugin-installed in the Updates group, after --update and before the next section", () => {
    const line =
      "  --plugin-installed      With --update: you installed the groundwork plugin, so also remove the unedited guard hooks and /customize copy it replaces";
    expect(USAGE).toContain(line);
    expect(USAGE.indexOf(line)).toBeGreaterThan(USAGE.indexOf("  --update "));
    expect(USAGE.indexOf(line)).toBeLessThan(USAGE.search(/^Other/m));
  });

  it("names the skill /groundwork:customize everywhere, except the one phrase that names the old copy a project still holds", () => {
    const rest = USAGE.replaceAll("/groundwork:customize", "").replace(
      "and /customize copy it replaces",
      "",
    );
    expect(rest).not.toContain("/customize");
  });

  it("does not leak the repo-internal templates/packs path", () => {
    expect(USAGE).not.toContain("templates/packs");
  });

  it("does not carry the conflict prose 'cannot be combined'", () => {
    expect(USAGE).not.toContain("cannot be combined");
    expect(USAGE.replaceAll(/\s+/g, " ")).not.toContain("cannot be combined");
  });

  it("is at most 41 lines", () => {
    expect(USAGE.trimEnd().split("\n").length).toBeLessThanOrEqual(41);
  });

  it("includes at least 4 example command lines", () => {
    const examples = USAGE.split("\n").filter((line) =>
      line.trimStart().startsWith("npx @monte3l/groundwork"),
    );
    expect(examples.length).toBeGreaterThanOrEqual(4);
  });
});

describe("usage errors are short", () => {
  let dir: string;
  let missing: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "usage-errors-"));
    missing = join(dir, "does-not-exist");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  function usageError(argv: string[]): CliUsageError {
    let thrown: unknown;
    try {
      main(argv);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    return thrown as CliUsageError;
  }

  const cases: [string, (dir: string, missing: string) => string[], RegExp][] =
    [
      [
        "an unknown option",
        (d) => [d, "--bogus"],
        /^unrecognized option: --bogus$/,
      ],
      [
        "a missing --name value",
        (d) => [d, "--name"],
        /^--name requires a value/,
      ],
      [
        "a missing --pack value",
        (d) => [d, "--pack"],
        /^--pack requires a value/,
      ],
      [
        "a repeated --name",
        (d) => [d, "--name", "a", "--name", "b"],
        /^--name given more than once/,
      ],
      [
        "an unexpected extra argument",
        (d) => [d, "extra"],
        /^unexpected argument\(s\): extra/,
      ],
      [
        "--adopt with --fresh",
        (d) => [d, "--adopt", "--fresh"],
        /^--adopt and --fresh are mutually exclusive/,
      ],
      [
        "an unknown --pack",
        (d) => [d, "--pack", "no-such-pack", "--skip-install"],
        /^unknown pack "no-such-pack" \(available: /,
      ],
      [
        "--add-pack on a missing directory",
        (_d, m) => [m, "--add-pack", "quality"],
        /is not an existing directory -- --add-pack stages packs into an existing project/,
      ],
      [
        "--check-update on a missing directory",
        (_d, m) => [m, "--check-update"],
        /is not an existing directory -- --check-update needs/,
      ],
      [
        "--update on a missing directory",
        (_d, m) => [m, "--update"],
        /is not an existing directory -- --update needs/,
      ],
      [
        "--list-packs <dir> on a missing directory",
        (_d, m) => ["--list-packs", m],
        /is not an existing directory -- --list-packs <dir> needs a project directory to inspect/,
      ],
    ];

  it.each(cases)(
    "%s: first line keeps its wording and no usage text follows",
    (_label, argv, firstLine) => {
      const { message } = usageError(argv(dir, missing));
      expect(message.split("\n")[0]).toMatch(firstLine);
      expect(message).not.toContain("usage: m3l-groundwork");
      expect(message).not.toContain(USAGE);
    },
  );

  it("reports a bare invocation as exactly 'missing <target-dir>'", () => {
    const { message } = usageError([]);
    expect(message).toBe("missing <target-dir>");
  });

  it("still prints USAGE to stdout for --help, returning undefined", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result: unknown = main(["--help"]);
    expect(result).toBeUndefined();
    expect(logSpy).toHaveBeenCalledWith(USAGE);
  });
});
