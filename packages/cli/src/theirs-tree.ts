// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The "theirs" side of an update: the project the running CLI would
 * bootstrap today, built in a private temp directory through the same code
 * paths fresh mode runs (baseline, then packs), plus the copies of the
 * groundwork plugin's files the update keeps (see `plugin-copies.ts`).
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveAsset, toPosixPath } from "./assets.js";
import { CLAUDE_DEST_SEGMENTS } from "./customize-paths.js";
import { emitTemplate } from "./emit.js";
import {
  hasWellFormedHookArgs,
  isRecord,
  mergeSettingsHooks,
} from "./merge-json.js";
import type { SettingsHooksFragment } from "./merge-json.js";
import { installPack, listPackNames, loadPack, packsRootDir } from "./packs.js";
import { DECISION_GATE_HOOK_PATH, GUARD_HELPERS } from "./plugin-copies.js";
import type { PluginCopies } from "./plugin-copies.js";
import { pluginDir, readCustomizeSkillPayload } from "./plugin.js";
import type { TokenTable } from "./tokens.js";

/**
 * Who placed a file: the baseline (`core`), the `/customize` skill
 * (`skill`) or a pack (`pack:<name>`).
 *
 * @example
 * ```ts
 * const source: FileSource = "pack:quality";
 * ```
 */
export type FileSource = "core" | "skill" | `pack:${string}`;

/**
 * What {@link buildTheirsTree} needs: the token table to apply, the packs to
 * install (in order), optional overrides of the running CLI's
 * `templates/core` and `templates/packs`, and the plugin `copies` the update
 * keeps (none when absent).
 *
 * @example
 * ```ts
 * const input: TheirsTreeInput = { tokens: { PROJECT_NAME: "acme" }, packNames: ["quality"] };
 * ```
 */
export interface TheirsTreeInput {
  readonly tokens: TokenTable;
  readonly packNames: readonly string[];
  readonly coreDir?: string | undefined;
  readonly packsRoot?: string | undefined;
  readonly copies?: PluginCopies | undefined;
}

/**
 * A built theirs tree: its directory, the source of every file written
 * (keyed by `/`-separated project path), the requested packs this CLI no
 * longer ships, and an idempotent `cleanup()` that removes the directory.
 *
 * @example
 * ```ts
 * const theirs: TheirsTree = buildTheirsTree({ tokens, packNames: [] });
 * theirs.cleanup();
 * ```
 */
export interface TheirsTree {
  readonly dir: string;
  readonly sources: ReadonlyMap<string, FileSource>;
  readonly missingPacks: readonly string[];
  readonly cleanup: () => void;
}

function removeTree(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

/** Records every written path under its `/`-separated form. */
function record(
  sources: Map<string, FileSource>,
  paths: readonly string[],
  source: FileSource,
): void {
  for (const path of paths) sources.set(toPosixPath(path), source);
}

const SETTINGS = ".claude/settings.json";
const PLUGIN_HOOKS_PREFIX = "${CLAUDE_PLUGIN_ROOT}/hooks/";
const PROJECT_HOOKS_PREFIX = "${CLAUDE_PROJECT_DIR}/.claude/hooks/";

type HookEntry = SettingsHooksFragment[string][number];
type HookHandler = HookEntry["hooks"][number];

/** Writes `bytes` at the project path `rel` under `dir`, creating its directories. */
function writeAt(dir: string, rel: string, bytes: Uint8Array | string): void {
  const to = join(dir, rel);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, bytes);
}

/** A handler re-pointed from the plugin root to the project's `.claude/hooks/`. */
function toProjectHandler(handler: Record<string, unknown>): HookHandler {
  const swap = (value: unknown): unknown =>
    typeof value === "string"
      ? value.replaceAll(PLUGIN_HOOKS_PREFIX, PROJECT_HOOKS_PREFIX)
      : value;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(handler)) {
    out[key] = Array.isArray(value)
      ? (value as readonly unknown[]).map(swap)
      : swap(value);
  }
  return out as unknown as HookHandler;
}

/** Whether a project handler runs one of `paths` (`.claude/hooks/<name>` project paths). */
function runsOneOf(handler: HookHandler, paths: ReadonlySet<string>): boolean {
  return [handler.command, ...(handler.args ?? [])].some(
    (part) =>
      part.startsWith(PROJECT_HOOKS_PREFIX) &&
      paths.has(`.claude/hooks/${part.slice(PROJECT_HOOKS_PREFIX.length)}`),
  );
}

/**
 * The handlers of a parsed `hooks` object that run one of `paths`, in order,
 * re-pointed at the project; empty groups and events are left out. A handler
 * that is not a well-formed command is a broken payload and throws.
 */
function wiringFor(
  hooks: unknown,
  paths: ReadonlySet<string>,
  repoint: boolean,
  what: string,
): SettingsHooksFragment {
  if (!isRecord(hooks)) throw new Error(`${what} has no hooks object`);
  const fragment: SettingsHooksFragment = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups))
      throw new Error(`${what}: ${event} is not a list`);
    const entries: HookEntry[] = [];
    for (const group of groups as readonly unknown[]) {
      const handlers = isRecord(group) ? group["hooks"] : undefined;
      if (!isRecord(group) || !Array.isArray(handlers)) {
        throw new Error(`${what}: a ${event} entry has no hooks list`);
      }
      const kept = (handlers as readonly unknown[])
        .map((handler) => {
          if (
            !isRecord(handler) ||
            typeof handler["command"] !== "string" ||
            !hasWellFormedHookArgs(handler)
          ) {
            throw new Error(`${what}: a ${event} handler is malformed`);
          }
          return repoint
            ? toProjectHandler(handler)
            : (handler as unknown as HookHandler);
        })
        .filter((handler) => runsOneOf(handler, paths));
      if (kept.length === 0) continue;
      const matcher = group["matcher"];
      entries.push({
        ...(typeof matcher === "string" ? { matcher } : {}),
        hooks: kept,
      });
    }
    if (entries.length > 0) fragment[event] = entries;
  }
  return fragment;
}

/** Merges `fragment` into the tree's `.claude/settings.json`, written as two-space JSON. */
function registerHooks(dir: string, fragment: SettingsHooksFragment): void {
  if (Object.keys(fragment).length === 0) return;
  const path = join(dir, SETTINGS);
  const merged = mergeSettingsHooks(
    JSON.parse(readFileSync(path, "utf8")) as unknown,
    fragment,
  );
  writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`);
}

/** Writes the kept guards and helpers from the plugin's hooks payload and registers the guards. */
function writeKeptHooks(
  dir: string,
  copies: PluginCopies,
  sources: Map<string, FileSource>,
): void {
  if (copies.keptHooks.length === 0 && copies.keptHelpers.length === 0) return;
  const hooksDir = join(pluginDir(), "hooks");
  for (const { path, source } of copies.keptHooks) {
    writeAt(
      dir,
      path,
      readFileSync(join(hooksDir, path.slice(".claude/hooks/".length))),
    );
    sources.set(path, source);
  }
  for (const path of copies.keptHelpers) {
    const helper = GUARD_HELPERS.find((candidate) => candidate.path === path);
    if (helper === undefined) throw new Error(`${path} is not a guard helper`);
    writeAt(dir, path, readFileSync(join(hooksDir, helper.payload)));
    sources.set(path, "core");
  }
  const manifest = join(hooksDir, "hooks.json");
  const parsed = JSON.parse(readFileSync(manifest, "utf8")) as unknown;
  registerHooks(
    dir,
    wiringFor(
      isRecord(parsed) ? parsed["hooks"] : undefined,
      new Set(copies.keptHooks.map((hook) => hook.path)),
      true,
      manifest,
    ),
  );
}

/** Writes the decision gate and its `UserPromptSubmit` wiring from the harness-extras pack. */
function writeDecisionGate(
  dir: string,
  packsRoot: string,
  sources: Map<string, FileSource>,
): void {
  const pack = loadPack("harness-extras", packsRoot);
  writeAt(
    dir,
    DECISION_GATE_HOOK_PATH,
    readFileSync(join(pack.filesDir, DECISION_GATE_HOOK_PATH)),
  );
  sources.set(DECISION_GATE_HOOK_PATH, "core");
  const prompt = pack.manifest.wiring.settings["UserPromptSubmit"];
  registerHooks(
    dir,
    wiringFor(
      { UserPromptSubmit: prompt ?? [] },
      new Set([DECISION_GATE_HOOK_PATH]),
      false,
      "the harness-extras pack's wiring",
    ),
  );
}

/** Writes the whole `/customize` payload, sourced `skill`. */
function writeSkill(dir: string, sources: Map<string, FileSource>): void {
  for (const file of readCustomizeSkillPayload()) {
    const path = [...CLAUDE_DEST_SEGMENTS, file.name].join("/");
    writeAt(dir, path, file.bytes);
    sources.set(path, "skill");
  }
}

/**
 * Builds, in a fresh `m3l-theirs-*` directory under `os.tmpdir()`, exactly
 * what a fresh bootstrap with `packNames` would write today. A pack the CLI
 * no longer ships is listed in `missingPacks` instead of failing the build.
 * A file a pack writes is attributed to the pack even when the baseline
 * wrote it first; a file a pack only merged wiring into stays `core`. Any
 * failure removes the directory (best effort) before rethrowing the
 * original error. The caller must call `cleanup()` (preferably in a
 * `finally`); `cleanup()` throws when the directory cannot be removed, so
 * the caller can report what was left behind.
 *
 * @throws the underlying emit or install error when the tree cannot be
 *   built (for instance an unreadable `templates/core`), never an error
 *   from the removal that follows it.
 *
 * @example
 * ```ts
 * import { buildTheirsTree } from "./theirs-tree.js";
 *
 * const theirs = buildTheirsTree({ tokens: { PROJECT_NAME: "acme" }, packNames: ["quality"] });
 * try {
 *   console.log(theirs.sources.get("package.json")); // "core"
 * } finally {
 *   theirs.cleanup();
 * }
 * ```
 */
export function buildTheirsTree(input: TheirsTreeInput): TheirsTree {
  const coreDir =
    input.coreDir ??
    resolveAsset({ repo: "templates/core", local: "templates/core" });
  const packsRoot = input.packsRoot ?? packsRootDir();
  const dir = mkdtempSync(join(tmpdir(), "m3l-theirs-"));
  const sources = new Map<string, FileSource>();
  const missingPacks: string[] = [];
  try {
    record(
      sources,
      emitTemplate(coreDir, dir, input.tokens).filesWritten,
      "core",
    );
    const { copies } = input;
    if (copies !== undefined) writeKeptHooks(dir, copies, sources);
    const shipped = new Set(listPackNames(packsRoot));
    for (const name of input.packNames) {
      if (!shipped.has(name)) {
        missingPacks.push(name);
        continue;
      }
      const result = installPack(loadPack(name, packsRoot), dir, input.tokens);
      record(sources, result.filesWritten, `pack:${name}`);
    }
    if (copies?.keepsDecisionGate === true) {
      writeDecisionGate(dir, packsRoot, sources);
    }
    if (copies?.keptSkill !== undefined) writeSkill(dir, sources);
  } catch (error) {
    try {
      removeTree(dir);
    } catch {
      // Best effort: the build failure is what the caller must see, so a
      // failing removal never replaces it.
    }
    throw error;
  }
  return {
    dir,
    sources,
    missingPacks,
    cleanup: () => {
      removeTree(dir);
    },
  };
}
