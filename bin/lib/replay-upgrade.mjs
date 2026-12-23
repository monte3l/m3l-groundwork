// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The replay's G3 property: a project any recorded release bootstrapped
 * upgrades cleanly to the candidate. The runner bootstraps a fresh project
 * with each release's own published CLI, puts it through the same commands
 * and applies as a pinned snapshot, and {@link asUpgradeFindings} reports
 * what those checks find there as G3. {@link missedChanges},
 * {@link checkUntouchedPlan} and {@link checkUpgradeRecords} add what only a fresh project allows: its
 * owner changed nothing, so every record can be held to the disk.
 *
 * Like `replay.mjs`, nothing here spawns a process or touches the disk.
 */
import { SEVERITY, diffTrees, finding, isNewerVersion } from "./replay.mjs";

/** Properties whose failure on a fresh project means the upgrade failed. */
const UPGRADE_PROPERTIES = new Set(["G2", "G4", "G5", "G6"]);

/** Project paths a fresh bootstrap's lock tells every update to skip. */
const FRESH_SKIP = new Set(["README.md"]);

/** Plan actions that say the owner changed the file too. */
const OWNER_EDITED = new Set(["conflict", "review", "merge"]);

/** The three files installing a pack merges its wiring into. */
const PACK_WIRING = new Set([
  ".claude/settings.json",
  "package.json",
  "bin/lib/verify-steps.packs.json",
]);

/**
 * Which recorded releases to upgrade from, oldest first. `skipped` says why
 * a wanted release is left out: npm does not have it, so no project can come
 * from it, or it is newer than the candidate, which refuses it by contract.
 * `unknown` names the wanted versions the history does not record.
 *
 * @param {{history: {versions?: Record<string, object>}, published: string[], candidateVersion: string, wanted: "all" | string[]}} input
 * @returns {{releases: string[], skipped: string[], unknown: string[]}}
 */
export function planReleases({ history, published, candidateVersion, wanted }) {
  const recorded = Object.keys(history?.versions ?? {}).sort((a, b) =>
    isNewerVersion(a, b) ? 1 : isNewerVersion(b, a) ? -1 : 0,
  );
  const onNpm = new Set(published);
  const releases = [];
  const skipped = [];
  for (const version of recorded) {
    if (wanted !== "all" && !wanted.includes(version)) continue;
    if (isNewerVersion(version, candidateVersion))
      skipped.push(
        `upgrade from ${version}: newer than the candidate ${candidateVersion}, which refuses it by contract`,
      );
    else if (!onNpm.has(version))
      skipped.push(
        `upgrade from ${version}: not on npm, so no project was bootstrapped with it`,
      );
    else releases.push(version);
  }
  const unknown =
    wanted === "all" ? [] : wanted.filter((v) => !recorded.includes(v));
  return { releases, skipped, unknown };
}

/**
 * A fresh project's findings as G3: a refusal, a crash, a false record or a
 * silent keep there is a failed upgrade. The message keeps the property that
 * found it. G1 stays critical, and G7 and G8 stay what they are, because
 * none of them means the upgrade failed.
 */
export function asUpgradeFindings(findings) {
  return findings.map((f) =>
    UPGRADE_PROPERTIES.has(f.property)
      ? {
          ...f,
          property: "G3",
          severity: SEVERITY.G3,
          message: `${f.property}: ${f.message}`,
        }
      : f,
  );
}

/**
 * The template files that differ between what the release installed
 * (`before`) and what the candidate would (`after`), each project path to
 * content hash. An update that says "already up to date" while this names a
 * file has missed an upstream change.
 */
export function missedChanges({ before, after }) {
  return diffTrees(before, after).filter((path) => !FRESH_SKIP.has(path));
}

/**
 * G3, before the apply: nobody edited a fresh project, so a plan that asks
 * the owner about a file, or sees a local change in one, started from the
 * wrong base. Releases before 1.6.0 wrote no lock, so for their projects two
 * kinds of file are exempt: the `/customize` skill's, which have no recorded
 * base, and the ones pack wiring was merged into when `packs` were installed.
 *
 * @param {{repo: string, command: string, plan?: {base?: {lockSha256: string|null}, files?: Array<object>}, packs: string[]}} run
 */
export function checkUntouchedPlan({ repo, command, plan, packs }) {
  const lockless = plan?.base?.lockSha256 === null;
  const exempt = (file) =>
    lockless &&
    ((file.source === "skill" && file.baseSha256 === null) ||
      (packs.length > 0 && PACK_WIRING.has(file.path)));
  return (plan?.files ?? [])
    .filter(
      (file) =>
        // Already the candidate's copy: nothing is asked and nothing missed.
        file.action !== "current" &&
        (OWNER_EDITED.has(file.action) ||
          (file.oursSha256 != null &&
            file.baseSha256 != null &&
            file.oursSha256 !== file.baseSha256)) &&
        !exempt(file),
    )
    .map((file) =>
      finding(
        "G3",
        repo,
        command,
        `${file.path} is planned ${file.action}, but nobody edited it ("${file.reason ?? ""}")`,
      ),
    );
}

/** A hook file a settings entry runs, in its command or its arguments. */
const HOOK_FILE = /\.claude\/hooks\/[\w./-]+\.mjs/g;

/** Copies in a 1.x project of what the groundwork plugin runs instead. */
const isPluginCopy = (path) =>
  path.startsWith(".claude/hooks/guard-") ||
  path.startsWith(".claude/skills/customize/");

/** Every string in a parsed JSON value, at any depth. */
function strings(value) {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(strings);
}

/**
 * G3, after the apply: the move of the guards and `/customize` to the
 * groundwork plugin (2.0.0) never leaves a project without them unasked, or
 * with a broken hook. Every hook the settings register is on disk. Without
 * `confirmed` (`--plugin-installed`) no copy that was in `before` is gone.
 * With it no copy is left, in a project whose lock records them and where no
 * pack owns one: `packs` and a `lockless` project (before 1.6.0) keep theirs.
 *
 * @param {{repo: string, command: string, settings?: {invalid?: string, hooks?: object}, before: object, tree: object, confirmed: boolean, lockless: boolean, packs: string[]}} run
 */
export function checkPluginCopies({
  repo,
  command,
  settings,
  before,
  tree,
  confirmed,
  lockless,
  packs,
}) {
  const paths = (files) =>
    files instanceof Map ? [...files.keys()] : Object.keys(files);
  const disk = new Set(paths(tree));
  const out = [];
  const report = (message) =>
    out.push(finding("G3", repo, command, `after the upgrade, ${message}`));

  if (settings === undefined || settings.invalid !== undefined)
    report(
      `.claude/settings.json: ${settings?.invalid ?? "missing from the project"}`,
    );
  else {
    const registered = new Set(
      strings(settings.hooks).flatMap((text) => text.match(HOOK_FILE) ?? []),
    );
    for (const path of registered)
      if (!disk.has(path))
        report(`the settings run ${path}, which is not on disk`);
  }

  if (!confirmed) {
    for (const path of paths(before).filter(isPluginCopy))
      if (!disk.has(path))
        report(`${path} is gone, but nobody confirmed the plugin`);
  } else if (!lockless && packs.length === 0) {
    for (const path of [...disk].filter(isPluginCopy))
      report(`${path} is still there, though the plugin is confirmed`);
  }
  return out;
}

/**
 * G3, after the apply: the whole lock and ledger match the disk, not only
 * the files the update wrote (that is G6). The lock records the candidate's
 * version, and every file recorded as installed is on disk with the recorded
 * hash. A file that holds local changes (a merge, or pack wiring the update
 * left in place) keeps its base's hash by design, so only its presence is
 * checked. Nothing `previous` (the records before the apply) held may vanish
 * unless the update removed the file, or, for the ledger, the lock now
 * records it as a baseline file.
 *
 * @param {{repo: string, command: string, version: string, lock?: {invalid?: string, baseVersion?: string, files?: Array<object>}, ledger?: {invalid?: string, packs?: Array<object>}, previous?: {lock?: {files?: Array<object>}, ledger?: {packs?: Array<object>}}, plan?: {files?: Array<object>}, ops: Array<object>, tree: object}} run
 */
export function checkUpgradeRecords({
  repo,
  command,
  version,
  lock,
  ledger,
  previous,
  plan,
  ops,
  tree,
}) {
  const disk = tree instanceof Map ? tree : new Map(Object.entries(tree));
  const written = new Map(
    ops.filter((op) => op.kind !== "delete").map((op) => [op.target, op]),
  );
  const removed = new Set(
    ops
      .filter((op) => op.kind === "delete" || op.kind === "rename")
      .map((op) => op.entry.path),
  );
  const planned = new Map((plan?.files ?? []).map((f) => [f.path, f]));
  const hasLocalChanges = (path) => {
    const op = written.get(path);
    if (op !== undefined) return op.merged;
    const entry = planned.get(path);
    return entry !== undefined && entry.oursSha256 !== entry.baseSha256;
  };
  const out = [];
  const report = (message) =>
    out.push(finding("G3", repo, command, `after the upgrade, ${message}`));
  const hold = (record, path, sha) => {
    const actual = disk.get(path);
    if (actual === undefined)
      report(`${record} records ${path}, which is not on disk`);
    else if (actual !== sha && !hasLocalChanges(path))
      report(`${record}'s hash of ${path} does not match the disk`);
  };

  const lost = (record, before, after, as = "") => {
    const kept = new Set(after);
    for (const path of before)
      if (!kept.has(path) && !removed.has(path))
        report(`${record} no longer records ${path}${as}`);
  };
  const installed = (doc) =>
    (doc?.files ?? []).filter((file) => file.status === "installed");
  const paths = (files) => files.map((file) => file.path);

  if (lock?.invalid !== undefined) report(`the lock: ${lock.invalid}`);
  else {
    if (lock?.baseVersion !== version)
      report(
        `the lock records base ${lock?.baseVersion ?? "none"}, not the candidate's ${version}`,
      );
    for (const file of installed(lock))
      hold("the lock", file.path, file.baseSha256);
    lost(
      "the lock",
      paths(installed(previous?.lock)),
      paths(installed(lock)),
      " as installed",
    );
  }

  if (ledger?.invalid !== undefined) report(`the ledger: ${ledger.invalid}`);
  else {
    const packs = ledger?.packs ?? [];
    // A file that moved from a pack to the baseline leaves the ledger, and
    // the lock records it as core instead.
    const inBaseline = paths(
      installed(lock).filter((file) => file.source === "core"),
    );
    for (const pack of packs)
      for (const file of pack.files ?? [])
        if (file.sha256 !== null)
          hold(`the ledger (${pack.name})`, file.path, file.sha256);
    for (const before of previous?.ledger?.packs ?? []) {
      const after = packs.find((pack) => pack.name === before.name);
      if (after === undefined) {
        report(`the ledger no longer lists ${before.name}`);
        continue;
      }
      lost(
        `the ledger (${before.name})`,
        paths(before.files ?? []),
        [...(after.files ?? []), ...(after.dropped ?? []), ...inBaseline].map(
          (file) => (typeof file === "string" ? file : file.path),
        ),
      );
    }
  }
  return out;
}
