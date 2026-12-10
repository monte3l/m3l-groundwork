// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Isolates `--register-pack`'s write-failure branch: when the temp-sibling ->
 * ledger rename fails, the temp sibling is removed, the original error is
 * rethrown and a pre-existing ledger stays byte-identical. `node:fs`'s
 * `renameSync` and `rmSync` are replaced in this file ONLY (an
 * importOriginal-preserving `vi.mock`, since `vi.spyOn` cannot override a
 * named export of the real ESM `node:fs`); every other call is the real one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import type * as FsModule from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../src/main.js";
import { runRegisterPack } from "../src/register-pack.js";

const { renameSyncMock, rmSyncMock } = vi.hoisted(() => ({
  renameSyncMock: vi.fn(),
  rmSyncMock: vi.fn(),
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>();
  return { ...actual, renameSync: renameSyncMock, rmSync: rmSyncMock };
});

// The real functions: the named imports above are the mocks.
const { rmSync: realRmSync, renameSync: realRenameSync } =
  await vi.importActual<typeof FsModule>("node:fs");

const LEDGER = ".groundwork/installed-packs.json";
const TEMP = `${LEDGER}.tmp`;
const OLD_LEDGER = '{"schemaVersion":1,"packs":[{"name":"github"}]}\n';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "register-pack-wf-"));
  // Default: the real behavior; each test overrides once.
  renameSyncMock.mockImplementation(realRenameSync);
  rmSyncMock.mockImplementation(realRmSync);
  // A project holding a supply-chain file and an existing ledger.
  writeFileSync(join(root, ".gitleaks.toml"), "# project copy\n");
  mkdirSync(join(root, ".groundwork"));
  writeFileSync(join(root, LEDGER), OLD_LEDGER);
});

afterEach(() => {
  vi.restoreAllMocks();
  renameSyncMock.mockReset();
  rmSyncMock.mockReset();
  realRmSync(root, { recursive: true, force: true });
});

function register(): void {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  runRegisterPack(parseArgs([root, "--register-pack", "supply-chain"]));
}

describe("--register-pack when the ledger write fails", () => {
  it("removes the temp sibling, rethrows the rename error and keeps the old ledger", () => {
    const failure = new Error("EXDEV: simulated rename failure");
    renameSyncMock.mockImplementation(() => {
      throw failure;
    });

    expect(register).toThrow(failure);

    expect(existsSync(join(root, TEMP))).toBe(false);
    expect(readFileSync(join(root, LEDGER), "utf8")).toBe(OLD_LEDGER);
  });

  it("still rethrows the rename error when removing the temp sibling fails too", () => {
    const failure = new Error("EXDEV: simulated rename failure");
    renameSyncMock.mockImplementation(() => {
      throw failure;
    });
    rmSyncMock.mockImplementation(() => {
      throw new Error("EPERM: simulated cleanup failure");
    });

    expect(register).toThrow(failure);
    expect(readFileSync(join(root, LEDGER), "utf8")).toBe(OLD_LEDGER);
  });
});
