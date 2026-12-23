// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Fixtures of the plugin-copies suites: the groundwork plugin's hooks payload
 * (read from the checkout), a hand-pinned list of the nine guards and three
 * helpers, and builders of a project that holds 1.x copies of them.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BASE_DIR, BASE_SUFFIX, buildLock } from "../src/lock.js";
import type { Lock, LockFile } from "../src/lock.js";
import { readCustomizeSkillPayload } from "../src/plugin.js";
import { sha256, simulateOlder } from "./update-classify-fixtures.js";
import { changeLockFiles } from "./update-fixtures.js";

/** The plugin's hooks payload in this checkout. */
export const PAYLOAD_HOOKS = join(import.meta.dirname, "../../plugin/hooks");

/** The nine guard file names, pinned by hand. */
export const GUARD_NAMES = [
  "guard-branch-isolation.mjs",
  "guard-double-background.mjs",
  "guard-git-push-signed.mjs",
  "guard-hub-src-writes.mjs",
  "guard-js-extension.mjs",
  "guard-no-commonjs.mjs",
  "guard-protected-paths.mjs",
  "guard-readonly-bash.mjs",
  "guard-secret-writes.mjs",
] as const;

/** The guards a 1.10.0 and 1.11.0 baseline shipped (no guard-readonly-bash). */
export const CORE_GUARD_NAMES = GUARD_NAMES.filter(
  (name) => name !== "guard-readonly-bash.mjs",
);

export const guardPath = (name: string): string => `.claude/hooks/${name}`;

/** The three helpers: project path, and the payload path they come from. */
export const HELPERS = [
  {
    path: ".claude/hooks/lib/agent-roster.mjs",
    payload: "lib/agent-roster.mjs",
  },
  {
    path: ".claude/hooks/lib/hook-context.mjs",
    payload: "lib/hook-context.mjs",
  },
  { path: "bin/lib/signed-range.mjs", payload: "lib/signed-range.mjs" },
] as const;

export const SKILL_DIR = ".claude/skills/customize";
export const LOCK_PATH = ".groundwork/groundwork.lock.json";

/** One payload file's text. */
export function payloadText(rel: string): string {
  return readFileSync(join(PAYLOAD_HOOKS, rel), "utf8");
}

/** The skill's payload as project path to text. */
export function skillFiles(): Record<string, string> {
  return Object.fromEntries(
    readCustomizeSkillPayload().map((file) => [
      `${SKILL_DIR}/${file.name}`,
      file.bytes.toString("utf8"),
    ]),
  );
}

export function writeText(dir: string, path: string, text: string): void {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

/** A lock record of a copy: installed, with the hash of `text`. */
export function record(
  path: string,
  text: string,
  source = "core",
  status: LockFile["status"] = "installed",
): LockFile {
  return { path, source, baseSha256: sha256(text), status };
}

/** A fresh-origin lock over `files`. */
export function lockOf(
  files: readonly LockFile[],
  skip: readonly string[] = [],
  baseVersion = "1.11.0",
): Lock {
  return buildLock({
    baseVersion,
    origin: "fresh",
    tokens: {},
    via: "fresh",
    updatedAt: "2026-01-01T00:00:00.000Z",
    skip,
    files,
  });
}

/** Every file a 1.x project held from the plugin: path to text. */
export function legacyCopies(options?: {
  guards?: readonly string[];
  skill?: boolean;
}): Map<string, string> {
  const files = new Map<string, string>();
  for (const name of options?.guards ?? CORE_GUARD_NAMES)
    files.set(guardPath(name), payloadText(name));
  for (const helper of HELPERS)
    files.set(helper.path, payloadText(helper.payload));
  if (options?.skill !== false)
    for (const [path, text] of Object.entries(skillFiles()))
      files.set(path, text);
  return files;
}

/**
 * Turns a project of the current baseline into one a 1.x release left: the
 * eight core guards, the helpers and the skill are written, recorded in the
 * lock as unedited and snapshotted, and `.claude/settings.json` registers the
 * guards (the plugin's `hooks.json`, pointed at the project's copies).
 */
export function seedPluginCopies(dir: string): void {
  for (const [path, text] of legacyCopies()) {
    writeText(dir, path, text);
    writeText(dir, `${BASE_DIR}/${path}${BASE_SUFFIX}`, text);
  }
  const copies = legacyCopies();
  changeLockFiles(dir, (files) => [...files, ...legacyRecords(copies)]);
  const hooks = JSON.parse(
    readFileSync(join(PAYLOAD_HOOKS, "hooks.json"), "utf8").replaceAll(
      "${CLAUDE_PLUGIN_ROOT}/hooks/",
      "${CLAUDE_PROJECT_DIR}/.claude/hooks/",
    ),
  ) as { hooks: { PreToolUse: { hooks: { args: string[] }[] }[] } };
  const core = hooks.hooks.PreToolUse.map((group) => ({
    ...group,
    hooks: group.hooks.filter(
      (hook) =>
        !hook.args.some((arg) => arg.endsWith("guard-readonly-bash.mjs")),
    ),
  }));
  const settings = JSON.parse(
    readFileSync(join(dir, ".claude/settings.json"), "utf8"),
  ) as { hooks?: Record<string, unknown> };
  const text = `${JSON.stringify({ ...settings, hooks: { ...settings.hooks, PreToolUse: core } }, null, 2)}\n`;
  simulateOlder(dir, ".claude/settings.json", text);
}

/** The lock record of each of {@link legacyCopies}: skill files `skill`, others `core`. */
export function legacyRecords(copies: ReadonlyMap<string, string>): LockFile[] {
  return [...copies].map(([path, text]) =>
    record(path, text, path.startsWith(`${SKILL_DIR}/`) ? "skill" : "core"),
  );
}
