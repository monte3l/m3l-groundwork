// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Loads pack manifests from `templates/packs/<name>/pack.json` and installs
 * a pack's files + JSON wiring into a freshly-bootstrapped project. Adopt
 * mode never calls `installPack` -- it surveys packs into the report
 * (`observeWiring`; `pack-stage.ts`'s `stagePacks` stages them, inert) and
 * defers installation to `/customize`, which reads a project's real gate
 * runner before translating a pack's wiring (see inventory.ts). Both modes call `loadPack` for every
 * pack they handle (fresh mode: each `--pack`; adopt mode: every pack)
 * before writing anything, and `loadPack` refuses a prototype-sensitive
 * key in `wiring.settings`, `wiring.settingsTopLevel` or
 * `wiring.packageScripts`, so such a pack is neither installed nor staged.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { resolveAsset } from "./assets.js";
import type { CapCounts } from "./caps.js";
import { emitTemplate } from "./emit.js";
import { parseJsonc } from "./jsonc.js";
import { blockedAbsentNote } from "./survey/internal/blocked-path.js";
import {
  probePath,
  readFailure,
  recordedReadCode,
  unreadableNote,
} from "./survey/internal/read-guard.js";
import {
  isPrototypeSensitiveKey,
  isRecord,
  mergePackageScripts,
  mergeSettingsHooks,
  mergeSettingsTopLevel,
  mergeVerifySteps,
} from "./merge-json.js";
import type {
  SettingsHooksFragment,
  SettingsTopLevelFragment,
  VerifyStepAddition,
} from "./merge-json.js";
import type { TokenTable } from "./tokens.js";

export interface PackWiring {
  settings: SettingsHooksFragment;
  /** Top-level `.claude/settings.json` keys that aren't hook registrations (`statusLine`). Optional: packs that only register hooks omit it. */
  settingsTopLevel?: SettingsTopLevelFragment;
  packageScripts: Record<string, string>;
  verifySteps: VerifyStepAddition[];
}

export interface PackManifest {
  schemaVersion: number;
  name: string;
  description: string;
  /** One display line for `--list-packs` (non-blank, no line break, at most {@link SUMMARY_MAX_LENGTH} characters). Display-only: {@link canonicalManifestText} leaves it out, so it never changes a manifest hash. */
  summary: string;
  modes: string[];
  budget: CapCounts;
  requires: { paths: string[] } | undefined;
  wiring: PackWiring;
  adoptNotes: string | undefined;
  /** Shell commands, run in the target directory, that a fresh install needs before its first `pnpm verify` (fresh mode prints them; see main.ts). Optional: absent means no setup. */
  setupSteps?: string[] | undefined;
}

/** The longest `summary` a pack.json may carry, so a `--list-packs` row stays short. */
const SUMMARY_MAX_LENGTH = 60;

/**
 * Whether `text` holds a character that breaks or corrupts a one-line table
 * row: any C0 control (below U+0020, so tab, CR, LF, BEL and ESC), DEL
 * (U+007F), or the Unicode line and paragraph separators (U+2028, U+2029).
 */
function hasLineBreakingCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/** The manifest keys {@link canonicalManifestText} leaves out: display-only text that must never change a recorded hash. */
const DISPLAY_ONLY_KEYS: readonly string[] = ["summary"];

/**
 * The canonical text of a pack manifest -- the one form staging writes and
 * every manifest hash (ledger, template history) is taken over:
 * `JSON.stringify(value, null, 2)` plus a trailing newline, with the
 * display-only top-level `summary` key removed. Dropping it keeps every hash
 * recorded before `summary` existed valid, and lets a summary be reworded
 * without making an installed pack look outdated. Every other key keeps its
 * order and value. `undefined` when `JSON.stringify` yields no text (a
 * `toJSON` returning `undefined`).
 *
 * @example
 * ```ts
 * import { canonicalManifestText } from "./packs.js";
 *
 * canonicalManifestText({ name: "demo", summary: "x", modes: ["fresh"] });
 * // the text of { "name": "demo", "modes": ["fresh"] }, two-space indented
 * ```
 */
export function canonicalManifestText(value: unknown): string | undefined {
  const projected = isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          ([key]) => !DISPLAY_ONLY_KEYS.includes(key),
        ),
      )
    : value;
  // JSON.stringify is typed string but yields undefined for some inputs.
  const text: unknown = JSON.stringify(projected, null, 2);
  return typeof text === "string" ? `${text}\n` : undefined;
}

/**
 * `manifest` as staging writes it: its {@link canonicalManifestText}, so
 * without the display-only `summary`; `undefined` when `JSON.stringify`
 * yields no text (a `toJSON` returning `undefined`).
 *
 * @example
 * ```ts
 * import { loadPack, serializePackManifest } from "./packs.js";
 *
 * const text = serializePackManifest(loadPack("quality").manifest);
 * ```
 */
export function serializePackManifest(
  manifest: PackManifest,
): string | undefined {
  return canonicalManifestText(manifest);
}

/**
 * The sha256 (lowercase hex) of `manifest` as {@link serializePackManifest}
 * writes it -- the `manifestSha256` the ledger and the template history
 * record.
 *
 * @throws `Error` when the manifest does not serialize to JSON text.
 *
 * @example
 * ```ts
 * import { loadPack, packManifestSha256 } from "./packs.js";
 *
 * console.log(packManifestSha256(loadPack("quality").manifest));
 * ```
 */
export function packManifestSha256(manifest: PackManifest): string {
  const text = serializePackManifest(manifest);
  if (text === undefined) {
    throw new Error(`pack "${manifest.name}"'s manifest is not JSON`);
  }
  return createHash("sha256").update(text).digest("hex");
}

export interface Pack {
  manifest: PackManifest;
  filesDir: string;
}

/** `templates/packs`, resolved the same way `templatesCoreDir()` resolves `templates/core`. */
export function packsRootDir(): string {
  return resolveAsset({ repo: "templates/packs", local: "templates/packs" });
}

/** Names of every pack directory that has a `pack.json` under `root`, sorted for deterministic install order. `root` defaults to `templates/packs`, overridable for tests. */
export function listPackNames(root: string = packsRootDir()): string[] {
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(root, entry.name, "pack.json")),
    )
    .map((entry) => entry.name)
    .sort();
}

/** A pack's own `name` becomes a path segment under `.groundwork/packs/`, so it must be a bare lowercase identifier: no separators, no `..`. */
const PACK_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

const CAP_KEYS = [
  "agents",
  "skills",
  "hooks",
  "workflows",
  "scripts",
] as const satisfies readonly (keyof CapCounts)[];

/** True when `budget` has an own non-negative integer for every {@link CapCounts} key (one read per key). */
function isValidBudget(budget: unknown): budget is CapCounts {
  if (!isRecord(budget)) return false;
  return CAP_KEYS.every((key) => {
    if (!Object.hasOwn(budget, key)) return false;
    const value: unknown = budget[key];
    return Number.isInteger(value) && (value as number) >= 0;
  });
}

/** The two CLI modes a pack's `modes` may name (see mode.ts). */
const PACK_MODES: readonly string[] = ["fresh", "adopt"];

/** The `bin/lib/verify-steps.mjs` groups a pack's verify step may join. */
const VERIFY_GROUPS: readonly string[] = [
  "format",
  "lint",
  "typecheck",
  "build",
  "test",
];

/** Throws, naming the entry's 0-based `index` and the offending field, when one `wiring.verifySteps[]` entry isn't an object, lacks a string `id`/`name`, lacks a non-empty string-array `cmd`, or names an unknown `group`. Each field is read once into a local before it is checked. */
function assertValidVerifyStep(
  name: string,
  step: unknown,
  index: number,
): void {
  const where = `pack "${name}": pack.json's wiring.verifySteps[${String(index)}]`;
  if (!isRecord(step)) {
    throw new Error(
      `${where} must be an object, got ${String(JSON.stringify(step))}`,
    );
  }
  for (const key of ["id", "name"] as const) {
    const value: unknown = Object.hasOwn(step, key) ? step[key] : undefined;
    if (typeof value !== "string") {
      throw new Error(
        `${where}.${key} must be a string, got ${String(JSON.stringify(value))}`,
      );
    }
  }
  const cmd: unknown = Object.hasOwn(step, "cmd") ? step["cmd"] : undefined;
  if (
    !Array.isArray(cmd) ||
    cmd.length === 0 ||
    !(cmd as unknown[]).every((part) => typeof part === "string")
  ) {
    throw new Error(
      `${where}.cmd must be a non-empty array of strings, got ${String(JSON.stringify(cmd))}`,
    );
  }
  const group: unknown = Object.hasOwn(step, "group")
    ? step["group"]
    : undefined;
  if (typeof group !== "string" || !VERIFY_GROUPS.includes(group)) {
    throw new Error(
      `${where} group ${String(JSON.stringify(group))} must be one of ${VERIFY_GROUPS.join(", ")}`,
    );
  }
}

/**
 * Throws, naming the pack, the field and the key, when one of `fragment`'s own
 * enumerable keys is prototype-sensitive ({@link isPrototypeSensitiveKey}).
 * `Object.keys` sees a `__proto__` key here because `parseJsonc`, like
 * `JSON.parse`, creates it as an ordinary own data property. Only the
 * fragment's own top-level keys are checked: they are the names a merge
 * writes, while everything nested below them is an opaque value.
 */
function assertNoPrototypeSensitiveKeys(
  name: string,
  field: string,
  fragment: Record<string, unknown>,
): void {
  for (const key of Object.keys(fragment)) {
    if (isPrototypeSensitiveKey(key)) {
      throw new Error(
        `pack "${name}": pack.json's wiring.${field} must not use the prototype-sensitive key ${JSON.stringify(key)}`,
      );
    }
  }
}

/**
 * Throws, naming the offending key or value, when `wiring.settings`/`packageScripts` is missing or isn't an object, `verifySteps` is missing or isn't an array, any `verifySteps[]` entry is malformed (see {@link assertValidVerifyStep}), or `settings`, `packageScripts` or (when it is an object) `settingsTopLevel` has a prototype-sensitive own key (see {@link assertNoPrototypeSensitiveKeys}).
 * Those three are the only wiring fields whose keys a merge writes; `verifySteps` ids are values. An absent or non-object `settingsTopLevel` is not rejected here.
 */
function assertValidWiringShape(
  name: string,
  wiring: Record<string, unknown>,
): void {
  for (const key of ["settings", "packageScripts"] as const) {
    const value: unknown = Object.hasOwn(wiring, key) ? wiring[key] : undefined;
    if (!isRecord(value)) {
      throw new Error(
        `pack "${name}": pack.json's wiring.${key} must be an object`,
      );
    }
    assertNoPrototypeSensitiveKeys(name, key, value);
  }
  const topLevel: unknown = Object.hasOwn(wiring, "settingsTopLevel")
    ? wiring["settingsTopLevel"]
    : undefined;
  if (isRecord(topLevel)) {
    assertNoPrototypeSensitiveKeys(name, "settingsTopLevel", topLevel);
  }
  const steps: unknown = Object.hasOwn(wiring, "verifySteps")
    ? wiring["verifySteps"]
    : undefined;
  if (!Array.isArray(steps)) {
    throw new Error(
      `pack "${name}": pack.json's wiring.verifySteps must be an array`,
    );
  }
  (steps as unknown[]).forEach((step, index) => {
    assertValidVerifyStep(name, step, index);
  });
}

/** True when `steps` is a non-empty array of non-empty strings, none containing a line break -- each is printed as one indented line. */
function isValidSetupSteps(steps: unknown): steps is string[] {
  return (
    Array.isArray(steps) &&
    steps.length > 0 &&
    (steps as unknown[]).every(
      (step) => typeof step === "string" && step !== "" && !/[\r\n]/.test(step),
    )
  );
}

/** Loads and validates one pack's manifest from under `root` (default `templates/packs`, overridable for tests). Throws, naming the available packs, if unknown; throws naming the pack and the problem if malformed, including a prototype-sensitive key in its wiring (see {@link assertValidWiringShape}) or a `setupSteps` that is present but not a non-empty array of single-line, non-empty strings. */
export function loadPack(name: string, root: string = packsRootDir()): Pack {
  const packDir = join(root, name);
  const manifestPath = join(packDir, "pack.json");

  if (!existsSync(manifestPath)) {
    const available = listPackNames(root);
    throw new Error(
      `unknown pack "${name}" -- available: ${available.length > 0 ? available.join(", ") : "(none)"}`,
    );
  }

  const parsed = parseJsonc(readFileSync(manifestPath, "utf8"));
  if (!parsed.ok) {
    throw new Error(
      `pack "${name}": pack.json failed to parse -- ${parsed.error}`,
    );
  }

  const raw: unknown = parsed.value;
  if (!isRecord(raw)) {
    throw new Error(
      `pack "${name}": pack.json must be an object, got ${String(JSON.stringify(raw))}`,
    );
  }
  const manifest = raw as unknown as PackManifest;
  if (manifest.schemaVersion !== 1) {
    throw new Error(
      `pack "${name}": unsupported pack.json schemaVersion ${JSON.stringify(manifest.schemaVersion)}`,
    );
  }
  const manifestName: unknown = manifest.name;
  if (
    typeof manifestName !== "string" ||
    !PACK_NAME_PATTERN.test(manifestName)
  ) {
    throw new Error(
      `pack "${name}": pack.json's pack name ${JSON.stringify(manifestName)} must match ${String(PACK_NAME_PATTERN)} (a bare lowercase identifier, no path separators)`,
    );
  }
  const summary: unknown = Object.hasOwn(raw, "summary")
    ? raw["summary"]
    : undefined;
  const summaryRule = `pack "${name}": pack.json's summary must be a non-blank, single-line string of at most ${String(SUMMARY_MAX_LENGTH)} characters`;
  if (typeof summary !== "string" || summary.trim() === "") {
    throw new Error(summaryRule);
  }
  if (summary.length > SUMMARY_MAX_LENGTH) {
    throw new Error(`${summaryRule}, got ${String(summary.length)} characters`);
  }
  if (hasLineBreakingCharacter(summary)) {
    throw new Error(
      `${summaryRule}, got ${JSON.stringify(summary)} (a control or line-separator character)`,
    );
  }
  const modes: unknown = manifest.modes;
  if (
    !Array.isArray(modes) ||
    modes.length === 0 ||
    !modes.every((mode) => typeof mode === "string")
  ) {
    throw new Error(
      `pack "${name}": pack.json's modes must be a non-empty array of strings`,
    );
  }
  const badMode = modes.find((mode) => !PACK_MODES.includes(mode));
  if (badMode !== undefined) {
    throw new Error(
      `pack "${name}": pack.json's mode ${JSON.stringify(badMode)} must be one of ${PACK_MODES.join(", ")}`,
    );
  }
  const wiring: unknown = manifest.wiring;
  if (!isRecord(wiring)) {
    throw new Error(`pack "${name}": pack.json's wiring must be an object`);
  }
  assertValidWiringShape(name, wiring);
  const budget: unknown = manifest.budget;
  if (!isValidBudget(budget)) {
    throw new Error(
      `pack "${name}": pack.json's budget must set ${CAP_KEYS.join(", ")} to non-negative integers`,
    );
  }
  const setupSteps: unknown = manifest.setupSteps;
  if (setupSteps !== undefined && !isValidSetupSteps(setupSteps)) {
    throw new Error(
      `pack "${name}": pack.json's setupSteps must be a non-empty array of single-line, non-empty strings`,
    );
  }
  // pack-stage.ts's stagePacks keys each pack's staging directory on
  // manifest.name, so a mismatch would let two pack directories collide.
  if (manifestName !== name) {
    throw new Error(
      `pack "${name}": pack.json's name "${manifestName}" does not match its directory name "${name}"`,
    );
  }

  return { manifest, filesDir: join(packDir, "files") };
}

function readJsonOrThrow(path: string): unknown {
  const parsed = parseJsonc(readFileSync(path, "utf8"));
  if (!parsed.ok) {
    throw new Error(`${path} failed to parse -- ${parsed.error}`);
  }
  return parsed.value;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

/**
 * Serializes `bin/lib/verify-steps.packs.json` to match exactly what
 * Prettier would produce for this shape: every field one per line except
 * `cmd`, whose short array of strings Prettier collapses onto a single
 * line when it fits within printWidth. `JSON.stringify(value, null, 2)`
 * never collapses an array, so writing this file through the generic
 * `writeJson` would fail `prettier --check` on every install. This printer
 * is scoped to exactly the one shape `VerifyStepAddition[]` has -- it is
 * not a general JSON formatter.
 */
function writeVerifyStepsPacksJson(
  path: string,
  steps: VerifyStepAddition[],
): void {
  mkdirSync(dirname(path), { recursive: true });
  if (steps.length === 0) {
    writeFileSync(path, "[]\n");
    return;
  }
  const lines = ["["];
  steps.forEach((step, index) => {
    const comma = index < steps.length - 1 ? "," : "";
    lines.push(
      "  {",
      `    "id": ${JSON.stringify(step.id)},`,
      `    "group": ${JSON.stringify(step.group)},`,
      `    "name": ${JSON.stringify(step.name)},`,
      `    "cmd": [${step.cmd.map((arg) => JSON.stringify(arg)).join(", ")}]`,
      `  }${comma}`,
    );
  });
  lines.push("]");
  writeFileSync(path, lines.join("\n") + "\n");
}

const SETTINGS_PRINT_WIDTH = 80;
const SETTINGS_MAX_DEPTH = 64;

type JsonScalar = string | number | boolean | null;

function isJsonScalar(value: unknown): value is JsonScalar {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function stringifyScalar(value: JsonScalar): string {
  const text: unknown = JSON.stringify(value);
  if (typeof text !== "string") {
    throw new Error(`settings.json value ${String(value)} is not serializable`);
  }
  return text;
}

/**
 * Prints `value` at `indent` (in spaces). `prefix` is what precedes the value
 * on its first line (indent plus any `"key": `) and `suffix` what follows its
 * last (a trailing comma or nothing) -- both count toward the one-line fit
 * check for an all-scalar array. Width is measured in UTF-16 code units
 * (`.length`), not Prettier's display width, so a line holding CJK or other
 * wide characters can stay collapsed where Prettier would expand it. See
 * {@link writeSettingsJson} for the shapes this reproduces and the known
 * divergences.
 */
function printSettingsValue(
  value: unknown,
  indent: number,
  prefix: string,
  suffix: string,
  depth: number,
): string {
  if (depth > SETTINGS_MAX_DEPTH) {
    throw new Error(
      `settings.json nests deeper than ${String(SETTINGS_MAX_DEPTH)} levels`,
    );
  }
  if (isJsonScalar(value)) return stringifyScalar(value);
  const pad = " ".repeat(indent + 2);
  const close = " ".repeat(indent);
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    if (items.length === 0) return "[]";
    if (items.every(isJsonScalar)) {
      const flat = `[${items.map(stringifyScalar).join(", ")}]`;
      if ((prefix + flat + suffix).length <= SETTINGS_PRINT_WIDTH) return flat;
    }
    const lines = items.map((item, index) => {
      const comma = index < items.length - 1 ? "," : "";
      return `${pad}${printSettingsValue(item, indent + 2, pad, comma, depth + 1)}${comma}`;
    });
    return `[\n${lines.join("\n")}\n${close}]`;
  }
  if (typeof value === "object") {
    // Match JSON.stringify: an own key whose value is undefined is omitted.
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return "{}";
    const lines = entries.map(([key, v], index) => {
      const comma = index < entries.length - 1 ? "," : "";
      const head = `${pad}${stringifyScalar(key)}: `;
      return `${head}${printSettingsValue(v, indent + 2, head, comma, depth + 1)}${comma}`;
    });
    return `{\n${lines.join("\n")}\n${close}}`;
  }
  throw new Error(`settings.json holds a non-JSON ${typeof value} value`);
}

/**
 * Serializes `.claude/settings.json` so it matches Prettier's JSON output
 * for the shapes a Claude Code settings file holds -- objects, arrays of
 * objects, and arrays of strings: 2-space indent, objects one key per line
 * (`{}` when empty), an array of objects expanded one element per line
 * (`[]` when empty), and an array of only scalars kept on one line --
 * `["a", "b"]` -- when that whole line, indent and key and any trailing
 * comma included, fits in 80 columns, else expanded one per line.
 * `JSON.stringify(value, null, 2)` always expands arrays, so a short
 * `permissions.deny` list written through `writeJson` fails
 * `prettier --check` after every pack install. Key order is preserved.
 *
 * This is not a general JSON formatter. It throws on a non-JSON value or
 * nesting past a fixed depth, and it diverges from Prettier in ways no
 * settings file reaches today: an array containing arrays or empty objects
 * is always expanded (Prettier collapses it when it fits); a wide numeric
 * array prints one number per line (Prettier fills several per line); width
 * is measured with `.length` code units rather than Prettier's display
 * width, so CJK or other wide characters can collapse a line Prettier would
 * expand; and numbers use `JSON.stringify`'s form (`1e+21`, where Prettier
 * keeps `1e21`).
 */
function writeSettingsJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${printSettingsValue(value, 0, "", "", 0)}\n`);
}

export interface PackInstallResult {
  filesWritten: string[];
  budget: CapCounts;
  /**
   * Every wiring item applied, in a stable order: `settings:<event>` per hook
   * event, then `settingsTopLevel:<key>`, `packageScripts:<name>` and
   * `verifySteps:<id>`, each in manifest order. Empty for a pack with no wiring.
   */
  wiringApplied: string[];
}

/**
 * Installs one pack into a target directory that already has the baseline
 * emitted (fresh mode only). Copies `files/` via the existing `emitTemplate`
 * unchanged, checks `requires.paths` against the just-emitted tree, then
 * applies the pack's three JSON wiring merges.
 */
export function installPack(
  pack: Pack,
  targetDir: string,
  tokens: TokenTable,
): PackInstallResult {
  const { manifest, filesDir } = pack;

  for (const relPath of manifest.requires?.paths ?? []) {
    if (!existsSync(join(targetDir, relPath))) {
      throw new Error(
        `pack "${manifest.name}" requires "${relPath}", which is missing from the target -- install the baseline first`,
      );
    }
  }

  const { filesWritten } = emitTemplate(filesDir, targetDir, tokens);

  const settingsPath = join(targetDir, ".claude", "settings.json");
  const existingSettings = existsSync(settingsPath)
    ? readJsonOrThrow(settingsPath)
    : {};
  let settings: unknown = existingSettings;
  // Only touch the hooks block when the pack registers hooks: merging an empty
  // fragment would still write an empty `hooks: {}` into a settings file that
  // had none.
  if (Object.keys(manifest.wiring.settings).length > 0) {
    settings = mergeSettingsHooks(settings, manifest.wiring.settings);
  }
  settings = mergeSettingsTopLevel(
    settings,
    manifest.wiring.settingsTopLevel ?? {},
  );
  writeSettingsJson(settingsPath, settings);

  if (Object.keys(manifest.wiring.packageScripts).length > 0) {
    const pkgPath = join(targetDir, "package.json");
    const pkg = readJsonOrThrow(pkgPath) as Record<string, unknown>;
    const { scripts, collisions } = mergePackageScripts(
      pkg["scripts"] as Record<string, string> | undefined,
      manifest.wiring.packageScripts,
    );
    if (collisions.length > 0) {
      throw new Error(
        `pack "${manifest.name}": package.json script collision(s): ${collisions.map((c) => c.name).join(", ")}`,
      );
    }
    pkg["scripts"] = scripts;
    writeJson(pkgPath, pkg);
  }

  if (manifest.wiring.verifySteps.length > 0) {
    const stepsPath = join(targetDir, "bin", "lib", "verify-steps.packs.json");
    const existingSteps = existsSync(stepsPath)
      ? readJsonOrThrow(stepsPath)
      : [];
    writeVerifyStepsPacksJson(
      stepsPath,
      mergeVerifySteps(existingSteps, manifest.wiring.verifySteps),
    );
  }

  return {
    filesWritten,
    budget: manifest.budget,
    wiringApplied: wiringItemNames(manifest.wiring),
  };
}

/**
 * The name of every wiring item `wiring` declares, in a stable order:
 * `settings:<event>` per hook event, then `settingsTopLevel:<key>`,
 * `packageScripts:<name>` and `verifySteps:<id>`, each in manifest order.
 * The one naming the ledger's `wiring.applied`/`wiring.skipped` items use,
 * whether a pack was installed ({@link installPack}) or only registered.
 *
 * @example
 * ```ts
 * import { loadPack, wiringItemNames } from "./packs.js";
 * console.log(wiringItemNames(loadPack("quality").manifest.wiring));
 * // e.g. ["verifySteps:file-budget"]
 * ```
 */
export function wiringItemNames(wiring: PackWiring): string[] {
  return [
    ...Object.keys(wiring.settings).map((e) => `settings:${e}`),
    ...Object.keys(wiring.settingsTopLevel ?? {}).map(
      (k) => `settingsTopLevel:${k}`,
    ),
    ...Object.keys(wiring.packageScripts).map((n) => `packageScripts:${n}`),
    ...wiring.verifySteps.map((step) => `verifySteps:${step.id}`),
  ];
}

/**
 * Reads `.claude/settings.json` for {@link observeWiring}. A failure that is
 * a fact about the project's own tree -- a permission failure
 * (`EACCES`/`EPERM`), a directory at the path (`EISDIR`), the file vanishing
 * after the exists probe or a dangling symlink (`ENOENT`), a symlink loop
 * (`ELOOP`) -- is recorded as an observation naming the path and errno, and
 * once in `undetermined` (so the adoption report shows it), and `undefined`
 * is returned; any other errno is about the machine and throws, naming the
 * path with the original failure as `cause`.
 */
function readSettingsOrObserve(
  settingsPath: string,
  observations: string[],
  undetermined: string[],
): string | undefined {
  try {
    return readFileSync(settingsPath, "utf8");
  } catch (error) {
    const code = recordedReadCode(error);
    if (code === undefined) throw readFailure(settingsPath, error);
    observations.push(
      `.claude/settings.json (${settingsPath}) exists but could not be read (${code})`,
    );
    // Called once per pack against the same file: record the note once.
    const note = unreadableNote(settingsPath, code);
    if (!undetermined.includes(note)) undetermined.push(note);
    return undefined;
  }
}

/**
 * Whether `path` exists, for {@link observeWiring}. A real `stat`, never
 * `existsSync`, so a file under a directory this process cannot search is
 * not observed as missing: an `EACCES`/`EPERM`/`ELOOP` is recorded as an
 * observation naming the path and errno, and `undefined` is returned so the
 * caller states neither "found" nor "not found". `ENOENT`/`ENOTDIR` answers
 * `false` only when nothing is really there: a dangling symlink at the path
 * or an ancestor, or a regular file blocking an ancestor, is observed and
 * recorded once in `undetermined` (the same note `conflicts.ts` records via
 * `blockedAbsentNote`) and answers `undefined`. Any other errno throws (see
 * `probePath`).
 */
function existsOrObserve(
  path: string,
  targetDir: string,
  observations: string[],
  undetermined: string[],
): boolean | undefined {
  const probe = probePath(path);
  if (probe.kind === "unresolvable") {
    observations.push(
      `could not check whether ${path} exists (${probe.code}) -- left undetermined, not reported missing`,
    );
    return undefined;
  }
  if (probe.kind === "present") return true;
  const note = blockedAbsentNote(path, targetDir);
  if (note === undefined) return false;
  observations.push(`${note} -- left undetermined, not reported missing`);
  // Called once per pack against the same path: record the note once.
  if (!undetermined.includes(note)) undetermined.push(note);
  return undefined;
}

/**
 * Index-level, adopt-mode-only facts about how a pack's wiring would land
 * against a real project's current `.claude/settings.json` and
 * `bin/lib/verify-steps.packs.json` -- never a verdict on whether it will
 * work. That verdict is a judgment call for `/customize`'s Step 0 (the
 * adopt-mode reconcile step in `/customize`) to make after reading the
 * project's real gate runner and hook config. A path this process cannot
 * reach (`EACCES`/`EPERM`/`ELOOP`) is observed with its errno, never as
 * "not found"; nor is a dangling symlink or a file blocking an ancestor
 * directory, which is also recorded once in `undetermined`. A
 * `.claude/settings.json` that exists but cannot be read for a reason that
 * is a property of the project's tree (`EACCES`/`EPERM`, `EISDIR`, `ENOENT`,
 * `ELOOP`) is observed with its errno and also recorded once in
 * `undetermined` -- adopt mode passes the survey's own list, so the report
 * shows it; any other errno throws.
 *
 * @example
 * ```ts
 * const undetermined: string[] = [];
 * const observations = observeWiring(targetDir, pack.manifest, undetermined);
 * ```
 */
export function observeWiring(
  targetDir: string,
  manifest: PackManifest,
  undetermined: string[] = [],
): string[] {
  const observations: string[] = [];

  const settingsPath = join(targetDir, ".claude", "settings.json");
  const settingsExists = existsOrObserve(
    settingsPath,
    targetDir,
    observations,
    undetermined,
  );
  if (settingsExists === false) {
    observations.push("no .claude/settings.json found");
  } else if (settingsExists) {
    const content = readSettingsOrObserve(
      settingsPath,
      observations,
      undetermined,
    );
    const parsed = content === undefined ? undefined : parseJsonc(content);
    if (parsed === undefined) {
      // Unreadable -- already recorded as an observation.
    } else if (!parsed.ok || !isRecord(parsed.value)) {
      observations.push(".claude/settings.json exists but could not be parsed");
    } else {
      const hooks = parsed.value["hooks"];
      for (const event of Object.keys(manifest.wiring.settings)) {
        const existingEntries = isRecord(hooks) ? hooks[event] : undefined;
        observations.push(
          Array.isArray(existingEntries) && existingEntries.length > 0
            ? `.claude/settings.json already has a "${event}" entry (${existingEntries.length} registration(s))`
            : `.claude/settings.json has no "${event}" entry yet`,
        );
      }
      for (const key of Object.keys(manifest.wiring.settingsTopLevel ?? {})) {
        observations.push(
          key in parsed.value
            ? `.claude/settings.json already sets a top-level "${key}" -- installing this pack would collide with it, so replacing it is a decision for the user`
            : `.claude/settings.json has no top-level "${key}" yet`,
        );
      }
    }
  }

  if (
    existsOrObserve(
      join(targetDir, ".claude", "settings.local.json"),
      targetDir,
      observations,
      undetermined,
    ) === true
  ) {
    observations.push(
      ".claude/settings.local.json is present and may shadow a merged hook entry",
    );
  }

  if (manifest.wiring.verifySteps.length > 0) {
    const stepsPath = join(targetDir, "bin", "lib", "verify-steps.packs.json");
    const stepsExist = existsOrObserve(
      stepsPath,
      targetDir,
      observations,
      undetermined,
    );
    if (stepsExist !== undefined) {
      observations.push(
        stepsExist
          ? "bin/lib/verify-steps.packs.json exists"
          : "no bin/lib/verify-steps.packs.json found -- no bin/verify.mjs-shaped gate runner detected",
      );
    }
  }

  return observations;
}
