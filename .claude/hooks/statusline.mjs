#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * statusLine: renders a fixed five-row layout -- session, model, context,
 * quota, work -- built entirely from the JSON Claude Code pipes to stdin
 * (code.claude.com/docs/en/statusline). Each row starts with a "gutter": a
 * short, dim, fixed-width label (e.g. "session") that lines the rows up
 * visually. A row with nothing to show renders a "placeholder" (a plain
 * filler segment) after its gutter instead of going blank, so every row is
 * always exactly one non-empty line. The five-row guarantee is
 * `renderStatusLine`'s own contract on the success path only: the CLI entry's
 * `catch` (bottom of this file) falls back to a single minimal `ctx --%` line
 * on a JSON-parse failure, by design -- the fallback must never itself risk
 * throwing, so it does not attempt to build five gutter+placeholder rows.
 *
 * Each row is width-fit against the real terminal width via
 * `statusline-layout.mjs`'s `fitRow`/`terminalColumns`/`displayWidth`: Anthropic's
 * docs state that `COLUMNS` must be read from the environment (`tput cols`
 * does not work inside a statusLine subprocess), and that reading is what lets
 * a narrow terminal drop its lowest-priority segments instead of wrapping
 * mid-line.
 *
 * `statusLine` is the one documented surface exposing live
 * `context_window.used_percentage` -- no hook event receives token/context
 * data -- so this is the one place a "when to compact" signal can live.
 *
 * Invariant: **no subprocess, no network.** The script runs on every new
 * assistant message (debounced 300ms; a new trigger cancels an in-flight
 * run), so a spawn here would be the most frequently paid cost in the whole
 * harness. Git state is read straight from `.git/HEAD` via `node:fs` -- a
 * local synchronous file read, not a `git` shell-out -- and memory from
 * `process.availableMemory()`/`os.totalmem()`, local syscalls (see
 * {@link resolveMemory} for why not `os.freemem()`). Every other field
 * (`context_window.*`, `workspace.*`, `model`, `effort`, `cost`,
 * `rate_limits`, `prompt_cache`, `agent`, ...) already arrives on stdin.
 *
 * Threshold values (70 / 90) match Anthropic's own documented multi-line
 * status-line example (green under 70, yellow 70-89, red 90+) rather than
 * inventing project-specific numbers.
 *
 * Advisory-only: any parse or read failure falls back to a minimal
 * `ctx --%` segment rather than an empty or broken status line.
 */
import { readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  GUTTER_WIDTH,
  PALETTES,
  displayWidth,
  fitRow,
  formatDuration,
  formatTokenCount,
  placeholder,
  resolvePalette,
  sanitizeDisplayText,
  segmentSeparator,
  terminalColumns,
} from "./statusline-layout.mjs";

// Re-exported so this module's public API keeps `sanitizeDisplayText`; the
// one implementation lives in `statusline-layout.mjs`.
export { sanitizeDisplayText };

export const WARN_THRESHOLD_PERCENT = 70;
export const HIGH_THRESHOLD_PERCENT = 90;
export const CONTEXT_BAR_WIDTH = 20;
export const QUOTA_BAR_WIDTH = 10;

/**
 * @typedef {{ id: string, priority: number, text: string, minWidth: number }} RowSegment
 * @typedef {import("./statusline-layout.mjs").Palette} Palette
 */

/**
 * Safe nested read: returns `undefined` as soon as any step along `path` is
 * not an object, so every segment below can probe a payload field without a
 * wall of `typeof` checks.
 *
 * @param {unknown} value
 * @param {...string} path
 * @returns {unknown}
 */
function pick(value, ...path) {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = /** @type {Record<string, unknown>} */ (current)[key];
  }
  return current;
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

/**
 * @param {unknown} payload the parsed statusLine stdin JSON
 * @returns {number | null} `context_window.used_percentage`, rounded and
 *   clamped to `[0, 100]`, or null when the session has no context-window
 *   data yet (before the first API response, or immediately after
 *   `/compact`).
 */
export function resolveUsedPercentage(payload) {
  const pct = pick(payload, "context_window", "used_percentage");
  return isFiniteNumber(pct)
    ? Math.min(100, Math.max(0, Math.round(pct)))
    : null;
}

/**
 * @param {number | null} pct
 * @returns {"unknown" | "ok" | "warn" | "high"}
 */
export function zoneForPercentage(pct) {
  if (pct === null) return "unknown";
  if (pct >= HIGH_THRESHOLD_PERCENT) return "high";
  if (pct >= WARN_THRESHOLD_PERCENT) return "warn";
  return "ok";
}

/**
 * @param {"unknown" | "ok" | "warn" | "high"} zone
 * @param {Readonly<Palette>} p the palette to paint with.
 * @returns {string} the ANSI color for a usage zone.
 */
function zoneColor(zone, p) {
  if (zone === "high") return p.danger;
  if (zone === "warn") return p.warning;
  return p.success;
}

/**
 * @param {number} pct clamped to `[0, 100]`.
 * @param {number} width
 * @returns {string} a `█`/`░` bar `width` cells wide.
 */
function renderBar(pct, width) {
  const filled = Math.min(width, Math.max(0, Math.round((pct / 100) * width)));
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

/**
 * @param {unknown} headContent raw `.git/HEAD` file content.
 * @returns {string | null} the branch name, or null for detached HEAD / a
 *   raw SHA / garbage.
 */
export function parseHeadRef(headContent) {
  if (typeof headContent !== "string") return null;
  const match = /^ref:\s*refs\/heads\/(.+)$/.exec(headContent.trim());
  return match ? match[1].trim() : null;
}

/**
 * @param {unknown} headContent raw `.git/HEAD` file content.
 * @returns {string | null} the abbreviated commit id when HEAD is detached (a
 *   rebase, a bisect, `git checkout <sha>`) -- a bare SHA-1 or SHA-256 hex id
 *   where a branch would be a `ref:` line -- or null. Kept apart from
 *   {@link parseHeadRef} so a commit id can never be mistaken for a branch name.
 */
export function parseDetachedHead(headContent) {
  if (typeof headContent !== "string") return null;
  const sha = headContent.trim();
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha) ? sha.slice(0, 7) : null;
}

/**
 * @param {unknown} content raw `.git` file content (linked worktree /
 *   submodule case).
 * @returns {string | null} the pointed-to gitdir path, or null.
 */
export function parseGitdirPointer(content) {
  if (typeof content !== "string") return null;
  const match = /^gitdir:\s*(.+)$/m.exec(content);
  return match ? match[1].trim() : null;
}

/**
 * Walks upward from `startDir` looking for `.git` (a directory, the normal
 * case, or a file pointing at the real gitdir, the linked-worktree /
 * submodule case) and returns the directory that holds it -- the resolved
 * workspace root. Pure with respect to actual disk I/O -- all reads go
 * through the injected `readFile` -- so this is directly unit-testable
 * without touching a real filesystem.
 *
 * `payload.workspace.current_dir` is not always the repo root: it diverges the
 * moment a session `cd`s into a subdirectory or enters a worktree
 * in-session, so the branch is resolved by walking up rather than trusting
 * `startDir` verbatim.
 *
 * @param {(path: string) => string | null} readFile injected file reader;
 *   returns the file content or null when unreadable/absent.
 * @param {unknown} startDir directory to start the upward walk from; a
 *   non-string or empty value returns null rather than throwing.
 * @returns {string | null} the resolved workspace root, or null when no
 *   `.git` is found within the walk bound.
 */
export function resolveWorkspaceRoot(readFile, startDir) {
  if (typeof startDir !== "string" || startDir.length === 0) return null;

  let dir = startDir;
  for (let i = 0; i < 40; i++) {
    if (typeof readFile(join(dir, ".git", "HEAD")) === "string") return dir;
    if (typeof readFile(join(dir, ".git")) === "string") return dir;

    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/**
 * Reads the raw `HEAD` file from the workspace root {@link resolveWorkspaceRoot}
 * finds by walking upward from `startDir` -- handling both a `.git` directory
 * (the normal case) and a `.git` file pointing at the real gitdir (the
 * linked-worktree / submodule case).
 *
 * @param {(path: string) => string | null} readFile injected file reader;
 *   returns the file content or null when unreadable/absent.
 * @param {unknown} startDir directory to start the upward walk from; a
 *   non-string or empty value returns null rather than throwing.
 * @returns {string | null} the `HEAD` file's content, or null when it can't
 *   be resolved.
 */
export function readHead(readFile, startDir) {
  const dir = resolveWorkspaceRoot(readFile, startDir);
  if (dir === null) return null;

  const headContent = readFile(join(dir, ".git", "HEAD"));
  if (typeof headContent === "string") return headContent;

  const gitEntry = readFile(join(dir, ".git"));
  if (typeof gitEntry === "string") {
    const pointer = parseGitdirPointer(gitEntry);
    if (pointer === null || pointer.length === 0) return null;
    const resolvedGitDir = isAbsolute(pointer) ? pointer : join(dir, pointer);
    const linkedHead = readFile(join(resolvedGitDir, "HEAD"));
    return typeof linkedHead === "string" ? linkedHead : null;
  }

  return null;
}

/**
 * Builds a `{ id, priority, text, minWidth }` row segment, or `null` when
 * `text` is absent -- the shared shape every `format*Segment` function below
 * returns so `fitRow` can budget/drop them uniformly. Higher `priority`
 * survives longer as a row narrows.
 *
 * @param {string} id
 * @param {number} priority
 * @param {string | null | undefined} text
 * @param {number} minWidth
 * @returns {RowSegment | null}
 */
function seg(id, priority, text, minWidth) {
  return text === null || text === undefined
    ? null
    : { id, priority, text, minWidth };
}

/**
 * @param {string} label
 * @param {Readonly<Palette>} p the palette to paint with.
 * @returns {string} the dim, fixed-width row label.
 */
function gutter(label, p) {
  return `${p.muted}${label.padEnd(GUTTER_WIDTH)}${p.reset}`;
}

/**
 * @param {string} label
 * @param {ReadonlyArray<RowSegment | null>} segments
 * @param {number} columns
 * @param {Readonly<Palette>} p the palette to paint with.
 * @returns {string} one rendered row: a fixed gutter label plus the
 *   width-fit, separator-joined segments -- `placeholder` when every segment
 *   is absent, so every row always renders exactly one non-empty line.
 */
function buildRow(label, segments, columns, p) {
  const g = gutter(label, p);
  const nonEmpty = /** @type {RowSegment[]} */ (
    segments.filter((s) => s !== null)
  );
  if (nonEmpty.length === 0) return `${g}${placeholder(p)}`;
  const budget = columns - displayWidth(g);
  return `${g}${fitRow(nonEmpty, budget, segmentSeparator(p))}`;
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} dim `↳ agent-name` segment, or null when absent.
 */
export function formatAgentSegment(payload, p = PALETTES.default) {
  const name = pick(payload, "agent", "name");
  if (!isNonEmptyString(name)) return null;
  return seg(
    "agent",
    55,
    `${p.muted}↳ ${sanitizeDisplayText(name)}${p.reset}`,
    6,
  );
}

/**
 * Always renders, unlike most segments here: a session with no name is itself
 * worth seeing, and `payload.session_name` is absent until a `--name`,
 * `/rename`, or an AI-generated title exists.
 *
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment} the session name, or a dim `unnamed` marker -- never
 *   null.
 */
export function formatSessionNameSegment(payload, p = PALETTES.default) {
  const name = pick(payload, "session_name");
  const text = isNonEmptyString(name)
    ? sanitizeDisplayText(name)
    : `${p.muted}unnamed${p.reset}`;
  return /** @type {RowSegment} */ (seg("session_name", 100, text, 12));
}

/**
 * @param {string | null} branchName the resolved branch, or null.
 * @param {string | null} [detachedSha] the abbreviated commit id when HEAD is
 *   detached; only shown when there is no branch, so a rebase or bisect keeps
 *   its git segment instead of silently losing it.
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} the branch segment. `main` is flagged as a
 *   warning: this project's workflow is feature branches and PRs, never work
 *   directly on `main`.
 */
export function formatBranchSegment(
  branchName,
  detachedSha = null,
  p = PALETTES.default,
) {
  if (!isNonEmptyString(branchName)) {
    if (!isNonEmptyString(detachedSha)) return null;
    return seg(
      "branch",
      95,
      `${p.warning}detached @ ${sanitizeDisplayText(detachedSha)}${p.reset}`,
      8,
    );
  }
  const text =
    branchName === "main"
      ? `${p.danger}⚠ main${p.reset}`
      : `${p.accentAlt}🌿 ${sanitizeDisplayText(branchName)}${p.reset}`;
  return seg("branch", 95, text, 6);
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} the `🌳 name` segment, or null when
 *   `workspace.git_worktree` is absent/empty.
 */
export function formatWorktreeSegment(payload, p = PALETTES.default) {
  const name = pick(payload, "workspace", "git_worktree");
  if (!isNonEmptyString(name)) return null;
  return seg(
    "worktree",
    85,
    `${p.accentAlt}🌳 ${sanitizeDisplayText(name)}${p.reset}`,
    6,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} dim `owner/name` for the `origin` remote, with
 *   the host prefixed unless it is github.com; null outside a git repository
 *   or when no `origin` remote is configured.
 */
export function formatOriginRepoSegment(payload, p = PALETTES.default) {
  const host = pick(payload, "workspace", "repo", "host");
  const owner = pick(payload, "workspace", "repo", "owner");
  const name = pick(payload, "workspace", "repo", "name");
  if (!isNonEmptyString(owner) || !isNonEmptyString(name)) return null;
  const prefix =
    isNonEmptyString(host) && host !== "github.com" ? `${host}/` : "";
  return seg(
    "origin_repo",
    40,
    `${p.muted}${sanitizeDisplayText(`${prefix}${owner}/${name}`)}${p.reset}`,
    10,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} the model's display name (falling back to its
 *   id), or null when neither is present.
 */
export function formatModelSegment(payload, p = PALETTES.default) {
  const display = pick(payload, "model", "display_name");
  const id = pick(payload, "model", "id");
  const name = isNonEmptyString(display) ? display : id;
  if (!isNonEmptyString(name)) return null;
  return seg(
    "model",
    100,
    `${p.accent}${sanitizeDisplayText(name)}${p.reset}`,
    6,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} `effort.level`, or null when the current model
 *   doesn't support the effort parameter.
 */
export function formatEffortSegment(payload, p = PALETTES.default) {
  const level = pick(payload, "effort", "level");
  if (!isNonEmptyString(level)) return null;
  return seg(
    "effort",
    80,
    `${p.muted}effort${p.reset} ${p.accentStrong}${sanitizeDisplayText(level)}${p.reset}`,
    8,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} a `thinking` marker when extended thinking is
 *   enabled; hidden when it is off, since off is the uninteresting case.
 */
export function formatThinkingSegment(payload, p = PALETTES.default) {
  return pick(payload, "thinking", "enabled") === true
    ? seg("thinking", 60, `${p.accentStrong}thinking${p.reset}`, 8)
    : null;
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} a `⚡ fast` marker when fast mode is on.
 */
export function formatFastModeSegment(payload, p = PALETTES.default) {
  return pick(payload, "fast_mode") === true
    ? seg("fast_mode", 70, `${p.warning}⚡ fast${p.reset}`, 6)
    : null;
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} the output style's name, hidden for `default`.
 */
export function formatOutputStyleSegment(payload, p = PALETTES.default) {
  const name = pick(payload, "output_style", "name");
  if (!isNonEmptyString(name) || name === "default") return null;
  return seg(
    "output_style",
    40,
    `${p.muted}style ${sanitizeDisplayText(name)}${p.reset}`,
    8,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} the vim mode, or null when vim mode is off.
 */
export function formatVimModeSegment(payload, p = PALETTES.default) {
  const mode = pick(payload, "vim", "mode");
  if (!isNonEmptyString(mode)) return null;
  return seg(
    "vim_mode",
    50,
    `${p.accent}${sanitizeDisplayText(mode)}${p.reset}`,
    6,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} the context-window usage bar, colored by
 *   zone; null when the session has no context data yet.
 */
export function formatContextBarSegment(payload, p = PALETTES.default) {
  const pct = resolveUsedPercentage(payload);
  if (pct === null) return null;
  const color = zoneColor(zoneForPercentage(pct), p);
  return seg(
    "context_bar",
    50,
    `${color}${renderBar(pct, CONTEXT_BAR_WIDTH)}${p.reset}`,
    10,
  );
}

/**
 * Always renders: a dim `--%` stands in before the first API response and
 * right after `/compact`, when `used_percentage` is `null`.
 *
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment}
 */
export function formatContextPercentSegment(payload, p = PALETTES.default) {
  const pct = resolveUsedPercentage(payload);
  const text =
    pct === null
      ? `${p.muted}--%${p.reset}`
      : `${zoneColor(zoneForPercentage(pct), p)}${pct}%${p.reset}`;
  return /** @type {RowSegment} */ (seg("context_pct", 100, text, 3));
}

/**
 * The window the context percentages are measured against. Since Claude Code
 * 2.1.336, `used_percentage` is `total_input_tokens` as a share of the
 * auto-compact window, while `context_window_size` stays the full window
 * (code.claude.com/docs/en/statusline). No payload field carries the
 * auto-compact window, so it is estimated from the tokens used and the used
 * share. Older versions, and auto-compact off, measure against the full
 * window. The reported share is a rounded whole number, so a gap of under one
 * point to the full-window share is rounding, not a smaller window. Two
 * limits: at a very low share the estimate is coarse, and once the share is
 * capped at 100 the window reads as the tokens used.
 *
 * @param {unknown} payload
 * @returns {{ size: number, estimated: boolean } | null} the window size,
 *   unrounded, and whether it is an estimate; null when
 *   `context_window_size` is absent or non-positive.
 */
export function resolveContextWindow(payload) {
  const fullSize = pick(payload, "context_window", "context_window_size");
  if (!isFiniteNumber(fullSize) || fullSize <= 0) return null;
  const used = pick(payload, "context_window", "used_percentage");
  const remaining = pick(payload, "context_window", "remaining_percentage");
  const usedShare = isFiniteNumber(used)
    ? used
    : isFiniteNumber(remaining)
      ? 100 - remaining
      : null;
  const tokens = pick(payload, "context_window", "total_input_tokens");
  const full = { size: fullSize, estimated: false };
  if (usedShare === null || !isFiniteNumber(tokens) || tokens <= 0) {
    return full;
  }
  if (usedShare - (tokens / fullSize) * 100 < 1) return full;
  return { size: tokens / (usedShare / 100), estimated: true };
}

/**
 * @param {unknown} payload
 * @returns {RowSegment | null} `45k/200k`: tokens in the window over the
 *   window's size, or `200k/~400k` when the window is an estimated
 *   auto-compact window (rounded to two significant digits so a rounded
 *   percentage does not make it jitter); null when the tokens or the window
 *   size are absent or non-positive.
 */
export function formatContextDenominatorSegment(payload) {
  const numerator = pick(payload, "context_window", "total_input_tokens");
  const window = resolveContextWindow(payload);
  if (!isFiniteNumber(numerator) || numerator <= 0 || window === null) {
    return null;
  }
  const denominator = window.estimated
    ? `~${formatTokenCount(Number(window.size.toPrecision(2)))}`
    : formatTokenCount(window.size);
  const text = `${formatTokenCount(numerator)}/${denominator}`;
  return seg("context_denom", 80, text, 10);
}

/**
 * @param {"unknown" | "ok" | "warn" | "high"} zone
 * @returns {string | null} a `/compact` nudge once the window is filling up,
 *   null while there is plenty of room. This is the "when to compact" signal;
 *   what survives a compaction is a separate concern.
 */
export function buildCompactSuggestion(zone) {
  if (zone === "high") return "/compact now";
  if (zone === "warn") return "/compact soon";
  return null;
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} `~155k left`: the remaining share of the
 *   window from {@link resolveContextWindow}, plus a compact suggestion once
 *   the window passes the warn threshold; null when the remaining share or
 *   window size is absent.
 */
export function formatContextHeadroomSegment(payload, p = PALETTES.default) {
  const remainingPct = pick(payload, "context_window", "remaining_percentage");
  const window = resolveContextWindow(payload);
  if (!isFiniteNumber(remainingPct) || window === null) {
    return null;
  }
  const clamped = Math.min(100, Math.max(0, remainingPct));
  const color = zoneColor(zoneForPercentage(Math.round(100 - clamped)), p);
  const left = `~${formatTokenCount((clamped / 100) * window.size)} left`;
  const suggestion = buildCompactSuggestion(
    zoneForPercentage(Math.round(100 - clamped)),
  );
  const text =
    suggestion === null
      ? `${color}${left}${p.reset}`
      : `${color}${left}${p.reset}${segmentSeparator(p)}${color}${suggestion}${p.reset}`;
  return seg("context_headroom", 60, text, 10);
}

/**
 * @param {string} id
 * @param {string} label
 * @param {number} priority
 * @param {unknown} window one of `rate_limits.five_hour` / `seven_day` /
 *   `spend_limit`.
 * @param {number} nowMs
 * @param {Readonly<Palette>} p the palette to paint with.
 * @returns {RowSegment | null} `5h ███░░░░░░░ 23% ↻2h10m`; null when the
 *   window is absent (each window is independently absent, and Claude Code
 *   drops one once its `resets_at` passes).
 */
function formatQuotaWindow(id, label, priority, window, nowMs, p) {
  const used = pick(window, "used_percentage");
  if (!isFiniteNumber(used)) return null;

  const barPct = Math.min(100, Math.max(0, used));
  const color = zoneColor(zoneForPercentage(Math.round(barPct)), p);
  const resetsAt = pick(window, "resets_at");
  const resetText = isFiniteNumber(resetsAt)
    ? ` ${p.muted}↻${formatDuration(Math.floor(resetsAt - nowMs / 1000))}${p.reset}`
    : "";
  const text = `${p.muted}${label}${p.reset} ${color}${renderBar(barPct, QUOTA_BAR_WIDTH)}${p.reset} ${Math.round(used)}%${resetText}`;
  return seg(id, priority, text, 8);
}

/**
 * @param {unknown} payload
 * @param {number} nowMs
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null}
 */
export function formatFiveHourSegment(payload, nowMs, p = PALETTES.default) {
  return formatQuotaWindow(
    "five_hour",
    "5h",
    100,
    pick(payload, "rate_limits", "five_hour"),
    nowMs,
    p,
  );
}

/**
 * @param {unknown} payload
 * @param {number} nowMs
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null}
 */
export function formatSevenDaySegment(payload, nowMs, p = PALETTES.default) {
  return formatQuotaWindow(
    "seven_day",
    "7d",
    90,
    pick(payload, "rate_limits", "seven_day"),
    nowMs,
    p,
  );
}

/**
 * @param {unknown} payload
 * @param {number} nowMs
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} present only behind a Claude apps gateway that
 *   sets a spend limit for the user.
 */
export function formatSpendLimitSegment(payload, nowMs, p = PALETTES.default) {
  return formatQuotaWindow(
    "spend_limit",
    "spend",
    70,
    pick(payload, "rate_limits", "spend_limit"),
    nowMs,
    p,
  );
}

/**
 * @param {unknown} payload
 * @returns {RowSegment | null} the estimated session cost in USD.
 */
export function formatCostSegment(payload) {
  const cost = pick(payload, "cost", "total_cost_usd");
  if (!isFiniteNumber(cost) || cost < 0) return null;
  return seg("cost", 100, `$${cost.toFixed(2)}`, 5);
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} elapsed wall-clock time since the session
 *   started; hidden at zero, where `formatDuration` would read `now`.
 */
export function formatDurationSegment(payload, p = PALETTES.default) {
  const ms = pick(payload, "cost", "total_duration_ms");
  if (!isFiniteNumber(ms) || ms <= 0) return null;
  return seg(
    "duration",
    90,
    `${p.muted}${formatDuration(Math.floor(ms / 1000))}${p.reset}`,
    3,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} `+156/-23`; null when nothing has changed.
 */
export function formatLinesChangedSegment(payload, p = PALETTES.default) {
  const added = pick(payload, "cost", "total_lines_added");
  const removed = pick(payload, "cost", "total_lines_removed");
  const a = isFiniteNumber(added) ? added : 0;
  const r = isFiniteNumber(removed) ? removed : 0;
  if (a <= 0 && r <= 0) return null;
  return seg(
    "lines",
    70,
    `${p.success}+${a}${p.reset}${p.muted}/${p.reset}${p.danger}-${r}${p.reset}`,
    6,
  );
}

/**
 * @param {unknown} payload
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} `cache 91%`: the prompt-cache hit ratio, green
 *   while the cache is warm and yellow once it has gone cold (the next request
 *   then pays to rebuild it); null before the first API response.
 */
export function formatCacheSegment(payload, p = PALETTES.default) {
  const ratio = pick(payload, "prompt_cache", "hit_ratio");
  if (!isFiniteNumber(ratio)) return null;
  const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  const color =
    pick(payload, "prompt_cache", "warm") === true ? p.success : p.warning;
  return seg(
    "cache",
    60,
    `${p.muted}cache${p.reset} ${color}${pct}%${p.reset}`,
    8,
  );
}

/**
 * @param {number} bytes
 * @returns {string} gibibytes to one decimal, trailing `.0` dropped.
 */
function gigabytes(bytes) {
  return String(Math.round((bytes / 2 ** 30) * 10) / 10);
}

/**
 * Picks the free/total memory figures to display, identically on macOS and
 * Linux, with no subprocess.
 *
 * `os.freemem()` is not portable in meaning: on Linux it is `MemAvailable`
 * (free plus reclaimable cache), but on macOS it is only the free and
 * speculative pages, leaving out the large inactive/purgeable share the
 * kernel will happily reclaim -- so it understates what is available and can
 * leave the segment needlessly red on a healthy machine. `process.availableMemory()`
 * (Node 22+) counts that reclaimable share on both platforms, and on Linux also
 * respects a cgroup limit, so it is preferred. When it is missing (an older
 * Node in an adopted project) macOS shows no memory segment at all rather
 * than a number that means something else, while Linux falls back to
 * `os.freemem()`, whose meaning is right there.
 *
 * `total` is likewise capped at the cgroup limit when one applies, so a
 * container with a small limit on a large host reads as a fraction of the
 * container, not of the host.
 *
 * Pure and dependency-injected so both platforms' branches are testable from
 * either one.
 *
 * @param {{
 *   platform: string;
 *   totalmem: number;
 *   freemem: number;
 *   availableMemory?: unknown;
 *   constrainedMemory?: unknown;
 * }} sources
 * @returns {{ freemem: number, totalmem: number } | Record<string, never>}
 *   the figures in bytes, or `{}` when no trustworthy free figure exists.
 */
export function resolveMemory(sources) {
  const { platform, availableMemory, constrainedMemory } = sources;
  let total = sources.totalmem;
  if (
    isFiniteNumber(constrainedMemory) &&
    constrainedMemory > 0 &&
    constrainedMemory < total
  ) {
    total = constrainedMemory;
  }
  if (!isFiniteNumber(total) || total <= 0) return {};

  let free;
  if (isFiniteNumber(availableMemory) && availableMemory >= 0) {
    free = availableMemory;
  } else if (platform === "darwin") {
    return {};
  } else {
    free = sources.freemem;
  }
  if (!isFiniteNumber(free)) return {};

  return { freemem: Math.min(free, total), totalmem: total };
}

/**
 * @param {{ freemem?: unknown, totalmem?: unknown } | undefined} env
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {RowSegment | null} `9.2/32G free`, colored by how much is in use;
 *   null when either figure is absent.
 */
export function formatMemorySegment(env, p = PALETTES.default) {
  const freemem = env?.freemem;
  const totalmem = env?.totalmem;
  if (
    typeof freemem !== "number" ||
    !Number.isFinite(freemem) ||
    typeof totalmem !== "number" ||
    !Number.isFinite(totalmem) ||
    totalmem <= 0
  ) {
    return null;
  }
  const freePct = (freemem / totalmem) * 100;
  const zone = zoneForPercentage(100 - freePct);
  const text = `${zoneColor(zone, p)}${gigabytes(freemem)}/${gigabytes(totalmem)}G free${p.reset}`;
  return seg("memory", 50, text, 10);
}

/**
 * @param {unknown} payload
 * @param {{ branch?: unknown, detachedSha?: unknown } | undefined} env
 * @param {number} columns
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {string} the session row: session name, branch, worktree, agent,
 *   origin repo.
 */
export function buildSessionRow(payload, env, columns, p = PALETTES.default) {
  return buildRow(
    "session",
    [
      formatSessionNameSegment(payload, p),
      formatBranchSegment(
        typeof env?.branch === "string" ? env.branch : null,
        typeof env?.detachedSha === "string" ? env.detachedSha : null,
        p,
      ),
      formatWorktreeSegment(payload, p),
      formatAgentSegment(payload, p),
      formatOriginRepoSegment(payload, p),
    ],
    columns,
    p,
  );
}

/**
 * @param {unknown} payload
 * @param {number} columns
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {string} the model row: model, effort, thinking, fast mode, output
 *   style, vim mode.
 */
export function buildModelRow(payload, columns, p = PALETTES.default) {
  return buildRow(
    "model",
    [
      formatModelSegment(payload, p),
      formatEffortSegment(payload, p),
      formatThinkingSegment(payload, p),
      formatFastModeSegment(payload, p),
      formatOutputStyleSegment(payload, p),
      formatVimModeSegment(payload, p),
    ],
    columns,
    p,
  );
}

/**
 * @param {unknown} payload
 * @param {number} columns
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {string} the context row: usage bar, percent, denominator,
 *   headroom (with a compact suggestion once the window fills).
 */
export function buildContextRow(payload, columns, p = PALETTES.default) {
  return buildRow(
    "context",
    [
      formatContextBarSegment(payload, p),
      formatContextPercentSegment(payload, p),
      formatContextDenominatorSegment(payload),
      formatContextHeadroomSegment(payload, p),
    ],
    columns,
    p,
  );
}

/**
 * @param {unknown} payload
 * @param {{ now?: unknown } | undefined} env
 * @param {number} columns
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {string} the quota row: 5-hour, 7-day, and spend-limit windows.
 *   Renders a placeholder for anyone without a subscription rate limit.
 */
export function buildQuotaRow(payload, env, columns, p = PALETTES.default) {
  const nowMs = isFiniteNumber(env?.now) ? env.now : Date.now();
  return buildRow(
    "quota",
    [
      formatFiveHourSegment(payload, nowMs, p),
      formatSevenDaySegment(payload, nowMs, p),
      formatSpendLimitSegment(payload, nowMs, p),
    ],
    columns,
    p,
  );
}

/**
 * @param {unknown} payload
 * @param {{ freemem?: unknown, totalmem?: unknown } | undefined} env
 * @param {number} columns
 * @param {Readonly<Palette>} [p] the palette to paint with;
 *   the default ANSI-16 palette when omitted.
 * @returns {string} the work row: cost, duration, lines changed, cache, memory.
 */
export function buildWorkRow(payload, env, columns, p = PALETTES.default) {
  return buildRow(
    "work",
    [
      formatCostSegment(payload),
      formatDurationSegment(payload, p),
      formatLinesChangedSegment(payload, p),
      formatCacheSegment(payload, p),
      formatMemorySegment(env, p),
    ],
    columns,
    p,
  );
}

/**
 * @param {unknown} payload
 * @param {{
 *   now?: unknown;
 *   freemem?: unknown;
 *   totalmem?: unknown;
 *   branch?: unknown;
 *   detachedSha?: unknown;
 *   COLUMNS?: unknown;
 *   GROUNDWORK_STATUSLINE_THEME?: unknown;
 *   COLORFGBG?: unknown;
 *   NO_COLOR?: unknown;
 * }} [env] local-only, non-payload context: current time (ms), free/total
 *   memory (bytes), the resolved git branch name (or, on a detached HEAD, its short commit id), the terminal `COLUMNS`
 *   width, and the palette keys `resolvePalette` reads. Defaults to `{}` so a
 *   bare `renderStatusLine(payload)` call works and paints the default palette.
 * @returns {string} the full, always-five-line status-line output.
 */
export function renderStatusLine(payload, env = {}) {
  const columns = terminalColumns(env);
  const p = resolvePalette(env);
  return [
    buildSessionRow(payload, env, columns, p),
    buildModelRow(payload, columns, p),
    buildContextRow(payload, columns, p),
    buildQuotaRow(payload, env, columns, p),
    buildWorkRow(payload, env, columns, p),
  ].join("\n");
}

/**
 * @param {string} path
 * @returns {string | null}
 */
function safeReadFile(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * @param {string | null} headContent raw `HEAD` file content.
 * @returns {{ branch: string | null, detachedSha: string | null }}
 */
function resolveHeadState(headContent) {
  return {
    branch: parseHeadRef(headContent),
    detachedSha: parseDetachedHead(headContent),
  };
}

/**
 * Whether this module is the process's entry point (as opposed to being
 * imported by a test). `import.meta.url` is always the symlink-resolved path,
 * but `process.argv[1]` is kept exactly as typed, so comparing them directly
 * is false for any project under a symlinked directory -- macOS's `/tmp` and
 * `/var`, a symlinked home or volume, a symlinked workspace on Linux -- and the
 * script would then exit 0 having printed nothing at all.
 *
 * @returns {boolean}
 */
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// Only run when invoked directly, not when imported for testing.
if (isEntryPoint()) {
  let output;
  try {
    const payload = JSON.parse(await readStdin());
    const startDir =
      pick(payload, "workspace", "current_dir") ?? pick(payload, "cwd");
    output = renderStatusLine(payload, {
      now: Date.now(),
      ...resolveHeadState(readHead(safeReadFile, startDir)),
      COLUMNS: process.env["COLUMNS"],
      GROUNDWORK_STATUSLINE_THEME: process.env["GROUNDWORK_STATUSLINE_THEME"],
      COLORFGBG: process.env["COLORFGBG"],
      NO_COLOR: process.env["NO_COLOR"],
      ...resolveMemory({
        platform: process.platform,
        totalmem: os.totalmem(),
        freemem: os.freemem(),
        availableMemory: process.availableMemory?.(),
        constrainedMemory: process.constrainedMemory?.(),
      }),
    });
  } catch {
    output = "ctx --%";
  }
  process.stdout.write(`${output}\n`);
}
