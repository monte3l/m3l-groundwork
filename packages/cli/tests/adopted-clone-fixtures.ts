// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Fixtures for a clone of an adopted project: the recommended adopt
 * `.gitignore` tracks the lock, ledger, base, answers and the two reports but
 * not `.groundwork/inventory.json`, so a clone has everything except the
 * inventory.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildLock, LOCK_FILE, serializeLock } from "../src/lock.js";

/** A serialized, valid lock of the given origin. */
export function lockText(origin: "fresh" | "adopt"): string {
  return serializeLock(
    buildLock({
      baseVersion: "1.0.0",
      origin,
      tokens: { PROJECT_NAME: "acme" },
      via: origin,
      updatedAt: "2026-01-01T00:00:00.000Z",
      skip: [],
      files: [],
    }),
  );
}

/** Writes `files` (relative path to content) under `dir`, creating parents. */
export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/** The two reports a clone carries. */
export const CLONE_REPORTS: Record<string, string> = {
  ".groundwork/adoption-report.md": "# report\n",
  ".groundwork/customization-report.md": "# customized\n",
};

/** Everything else the recommended `.gitignore` tracks (no inventory). */
export const CLONE_TRACKED: Record<string, string> = {
  ".groundwork/installed-packs.json": '{"schemaVersion":1,"packs":[]}\n',
  ".groundwork/answers.json": "{}\n",
  ".groundwork/base/placeholder.base": "x\n",
};

/** Writes the full recommended tracked set (optionally without reports), adopt lock, no inventory. */
export function writeAdoptedClone(
  dir: string,
  options: { reports: boolean } = { reports: true },
): void {
  writeFiles(dir, {
    ...CLONE_TRACKED,
    ...(options.reports ? CLONE_REPORTS : {}),
    [LOCK_FILE]: lockText("adopt"),
  });
}
