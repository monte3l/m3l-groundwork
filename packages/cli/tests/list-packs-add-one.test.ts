// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The `Add one:` hint of `--list-packs <dir>` quotes the directory exactly
 * like the `--check-update` `Next` command: as is when it is only safe
 * characters, otherwise single-quoted.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatPackStatus } from "../src/list-packs-format.js";
import { inspectPackInstallations } from "../src/pack-installation.js";
import { resolveCliVersion } from "../src/inventory.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "add-one-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function addOne(targetDir: string): string | undefined {
  // An empty directory has every pack not installed, so the hint is printed.
  const report = inspectPackInstallations(root);
  return formatPackStatus(report, targetDir, 80).find((line) =>
    line.startsWith("Add one:"),
  );
}

describe("formatPackStatus: Add one", () => {
  it("prints a safe directory as is", () => {
    expect(addOne("/work/my-app")).toBe(
      "Add one:  npx @monte3l/groundwork /work/my-app --add-pack <name>",
    );
  });

  it("single-quotes a directory with a space", () => {
    expect(addOne("/work/my app")).toBe(
      "Add one:  npx @monte3l/groundwork '/work/my app' --add-pack <name>",
    );
  });

  it("writes each single quote in the directory as '\\''", () => {
    expect(addOne("/work/it's")).toBe(
      "Add one:  npx @monte3l/groundwork '/work/it'\\''s' --add-pack <name>",
    );
  });

  it("quotes a command substitution so a pasted line cannot run it", () => {
    expect(addOne("/work/$(rm -rf x)")).toBe(
      "Add one:  npx @monte3l/groundwork '/work/$(rm -rf x)' --add-pack <name>",
    );
  });

  it("escapes control characters before quoting", () => {
    const line = addOne("/work/a\u001bb") ?? "";
    expect(line).not.toContain("\u001b");
    expect(line).toBe(
      "Add one:  npx @monte3l/groundwork '/work/a\\x1bb' --add-pack <name>",
    );
  });
});

describe("formatPackStatus: Repair", () => {
  function repair(targetDir: string): string | undefined {
    // A ledger lists every pack but no file exists, so every pack is damaged.
    mkdirSync(join(root, ".groundwork"), { recursive: true });
    writeFileSync(
      join(root, ".groundwork", "installed-packs.json"),
      JSON.stringify({
        schemaVersion: 1,
        packs: [{ name: "licensing", cliVersion: resolveCliVersion() }],
      }),
    );
    const report = inspectPackInstallations(root, ["licensing"]);
    expect(report.packs[0]?.status.status).toBe("damaged");
    return formatPackStatus(report, targetDir, 80).find((line) =>
      line.startsWith("Repair:"),
    );
  }

  it("prints a safe directory as is", () => {
    expect(repair("/work/my-app")).toBe(
      "Repair:  npx @monte3l/groundwork /work/my-app --add-pack licensing --reinstall",
    );
  });

  it("single-quotes a directory with a space, like Add one", () => {
    expect(repair("/work/my app")).toBe(
      "Repair:  npx @monte3l/groundwork '/work/my app' --add-pack licensing --reinstall",
    );
  });

  it("quotes a command substitution and escapes control characters", () => {
    expect(repair("/work/$(rm -rf x)")).toBe(
      "Repair:  npx @monte3l/groundwork '/work/$(rm -rf x)' --add-pack licensing --reinstall",
    );
    const line = repair("/work/a\u001bb") ?? "";
    expect(line).not.toContain("\u001b");
    expect(line).toBe(
      "Repair:  npx @monte3l/groundwork '/work/a\\x1bb' --add-pack licensing --reinstall",
    );
  });
});
