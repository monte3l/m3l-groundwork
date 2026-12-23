// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Whether a `.claude/settings.json` text still runs a hook file: reads the
 * `hooks` object and matches each handler's `command` and `args` against the
 * hook's project path. Pure: reads and writes nothing.
 */
import { isRecord } from "./merge-json.js";

/** A path as the settings compare it: backslashes read as `/`. */
function slashed(text: string): string {
  return text.replaceAll("\\", "/");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Matches `path` as a whole path: not preceded or followed by a file-name character. */
function wholePath(path: string): RegExp {
  return new RegExp(`(?<![\\w.-])${escapeRegExp(path)}(?![\\w.-])`, "u");
}

/** `text` parsed, when it is a JSON object. */
function parseObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Not JSON: the callers treat it as settings with no hooks.
    return undefined;
  }
  return isRecord(value) ? value : undefined;
}

/** Whether a parsed hook handler names `pattern`'s path in its `command` or an `args` string. */
function handlerNames(handler: unknown, pattern: RegExp): boolean {
  if (!isRecord(handler)) return false;
  const command = handler["command"];
  if (typeof command === "string" && pattern.test(slashed(command))) {
    return true;
  }
  const args = handler["args"];
  return (
    Array.isArray(args) &&
    (args as readonly unknown[]).some(
      (arg) => typeof arg === "string" && pattern.test(slashed(arg)),
    )
  );
}

/** The `hooks` object of parsed settings, when it is one. */
function hooksOf(
  settings: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const hooks = settings?.["hooks"];
  return isRecord(hooks) ? hooks : undefined;
}

/**
 * Whether `settingsText` registers the hook at `path` (a project path): some
 * handler under `hooks` names it in its `command` or an `args` string, as a
 * whole path (backslashes read as slashes; a longer file name is not the
 * hook). False for text that is not a JSON object or has no `hooks` object.
 *
 * @example
 * ```ts
 * import { registersHook } from "./hook-registrations.js";
 *
 * const text = '{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"node","args":[".claude/hooks/inject-decision-gate.mjs"]}]}]}}';
 * registersHook(text, ".claude/hooks/inject-decision-gate.mjs"); // true
 * ```
 */
export function registersHook(settingsText: string, path: string): boolean {
  const hooks = hooksOf(parseObject(settingsText));
  if (hooks === undefined) return false;
  const pattern = wholePath(path);
  return Object.values(hooks).some(
    (groups) =>
      Array.isArray(groups) &&
      (groups as readonly unknown[]).some(
        (group) =>
          isRecord(group) &&
          Array.isArray(group["hooks"]) &&
          (group["hooks"] as readonly unknown[]).some((handler) =>
            handlerNames(handler, pattern),
          ),
      ),
  );
}
