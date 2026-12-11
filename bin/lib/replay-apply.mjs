// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * A deterministic model of `/customize update`'s Apply and Record steps
 * (`packages/plugin/skills/customize/update.md`, steps 8 and 10, and
 * `pack-install.md`'s "Update an installed pack" and "Record the pack"), for the replay's G6 property:
 * apply the staged update the way the skill would, then hold the lock and
 * the pack ledger to the disk and run the CLI again.
 *
 * The skill is prose an agent follows, so the replay cannot run it. This
 * model follows the text of the candidate's own skill where versions
 * differ: {@link recordRule} reads which packs its Record step re-records.
 * It does not apply pack wiring (settings, scripts, verify steps), refresh
 * `.claude/skills/customize/`, move `.groundwork/base/` forward or resolve a
 * conflict with the owner; it takes the staged bytes. Like `replay.mjs`,
 * nothing here touches the disk: the runner does the reads and writes.
 */
import { finding } from "./replay.mjs";

/**
 * How the model answers the skill's questions. `defaults` applies every
 * entry whose `default` is `apply` and skips the rest; `theirs` takes
 * groundwork's copy on every entry that offers it, the answer that changes
 * the most files.
 */
export const POLICIES = Object.freeze(["defaults", "theirs"]);

/** Plan actions that change a file when applied. */
const CHANGES = new Set(["take", "add", "merge", "delete", "rename"]);

/** Plan actions only the owner can settle; `theirs` takes groundwork's. */
const OWNER_DECIDES = new Set(["review", "conflict"]);

/**
 * Which ledger packs the candidate's Record step re-records, read from the
 * text of its `update.md`: `outdated-only` (every pack the plan marks
 * `outdated`), or `outdated-and-written` (also every ledger pack whose file
 * the update wrote, deleted or renamed), the rule since the skill says
 * `outdated: false` never exempts such a pack.
 *
 * @param {string} updateMd the candidate's `plugin/skills/customize/update.md`
 * @returns {"outdated-only" | "outdated-and-written"}
 */
export function recordRule(updateMd) {
  const text = String(updateMd ?? "").replace(/\s+/g, " ");
  return text.includes("`outdated: false` never exempts")
    ? "outdated-and-written"
    : "outdated-only";
}

/**
 * The file operations the skill would carry out for `policy`, and the
 * entries it could not apply because the plan names no staged path for
 * them. Whether that staged file exists on disk is the runner's check.
 *
 * Each operation: `kind` `write` (the bytes at `from`, relative to
 * `.groundwork/update/`, go to `target`), `delete` (`target` is removed) or
 * `rename` (`entry.path` is removed and `from` goes to `target`, the
 * `renamedTo` path). `merged` is true when the bytes are a merge, not
 * groundwork's copy.
 *
 * @param {{files?: Array<object>}} plan
 * @param {"defaults" | "theirs"} policy
 */
export function planApply(plan, policy) {
  const ops = [];
  const problems = [];
  for (const entry of plan?.files ?? []) {
    const chosen =
      policy === "defaults"
        ? entry.default === "apply" && CHANGES.has(entry.action)
        : CHANGES.has(entry.action) || OWNER_DECIDES.has(entry.action);
    if (!chosen) continue;
    const staged = entry.staged ?? {};
    const theirsGone =
      entry.action === "delete" ||
      (OWNER_DECIDES.has(entry.action) && entry.theirsSha256 == null);
    if (theirsGone) {
      ops.push({ entry, kind: "delete", target: entry.path, merged: false });
      continue;
    }
    const useMerged =
      entry.action === "merge" && typeof staged.merged === "string";
    const from = useMerged ? staged.merged : staged.theirs;
    if (typeof from !== "string") {
      problems.push(
        `${entry.path}: the plan says ${entry.action} but stages no file to apply`,
      );
      continue;
    }
    if (entry.action === "rename") {
      if (typeof entry.renamedTo !== "string") {
        problems.push(`${entry.path}: a rename with no renamedTo`);
        continue;
      }
      ops.push({
        entry,
        kind: "rename",
        from,
        target: entry.renamedTo,
        merged: false,
      });
      continue;
    }
    ops.push({
      entry,
      kind: "write",
      from,
      target: entry.path,
      merged: useMerged,
    });
  }
  return { ops, problems };
}

/** A copy of `files` as a path-keyed Map, in order. */
function byPath(files) {
  return new Map((files ?? []).map((r) => [r.path, r]));
}

/**
 * The lock the Record step writes: `lock-next.json` (which assumes every
 * default was accepted), patched with what was actually applied. An applied
 * entry is recorded `installed` with `baseSha256` = its `theirsSha256`; a
 * delete drops its record; a rename moves it to `renamedTo`; an
 * `apply`-default entry that was not applied gets the previous lock's
 * record back.
 *
 * @param {{lockNext: {files?: Array<object>}, previousLock?: {files?: Array<object>}, plan: {files?: Array<object>}, ops: Array<object>, now: string}} input
 */
export function nextLock({ lockNext, previousLock, plan, ops, now }) {
  const records = byPath(lockNext?.files);
  const previous = byPath(previousLock?.files);
  const applied = new Map(ops.map((op) => [op.entry.path, op]));
  for (const entry of plan?.files ?? []) {
    const op = applied.get(entry.path);
    if (op === undefined) {
      if (entry.default === "apply" && CHANGES.has(entry.action)) {
        if (typeof entry.renamedTo === "string")
          records.delete(entry.renamedTo);
        const before = previous.get(entry.path);
        if (before === undefined) records.delete(entry.path);
        else records.set(entry.path, before);
      }
      continue;
    }
    if (op.kind === "delete") {
      records.delete(entry.path);
      continue;
    }
    if (op.kind === "rename") records.delete(entry.path);
    records.set(op.target, {
      ...(records.get(op.target) ?? {}),
      path: op.target,
      source: entry.source,
      baseSha256: entry.theirsSha256,
      status: "installed",
    });
  }
  return { ...lockNext, updatedAt: now, files: [...records.values()] };
}

/** The pack a plan entry belongs to, or undefined for core and skill files. */
function packOf(entry) {
  return typeof entry?.source === "string" && entry.source.startsWith("pack:")
    ? entry.source.slice("pack:".length)
    : undefined;
}

/**
 * The ledger the Record step writes. Re-records each pack {@link recordRule}
 * names: an outdated pack from the plan's entries for it (a file matching
 * groundwork's copy gets its hash, one the owner kept gets `null`); any
 * other pack from its current entry, with the hash of each file the update
 * wrote, deleted or renamed brought up to date. `diskHash(path)` is the
 * file's hash after the apply, or `undefined` when it is absent.
 *
 * @param {{ledger?: {schemaVersion?: number, packs?: Array<object>}, plan: {cliVersion?: string, files?: Array<object>, packs?: Array<{name: string, outdated?: boolean}>}, ops: Array<object>, rule: string, diskHash: (path: string) => string | undefined, manifestSha256: (name: string) => string | undefined, now: string}} input
 */
export function nextLedger({
  ledger,
  plan,
  ops,
  rule,
  diskHash,
  manifestSha256,
  now,
}) {
  const outdated = new Set(
    (plan?.packs ?? []).filter((p) => p.outdated === true).map((p) => p.name),
  );
  const touched = new Set(
    ops.map((op) => packOf(op.entry)).filter((n) => n !== undefined),
  );
  const updated = new Set(outdated);
  if (rule === "outdated-and-written") for (const n of touched) updated.add(n);
  if (updated.size === 0) return ledger;

  const packs = [...(ledger?.packs ?? [])];
  const applied = new Map(ops.map((op) => [op.entry.path, op]));
  for (const name of updated) {
    const index = packs.findIndex((p) => p.name === name);
    const current = index >= 0 ? packs[index] : undefined;
    // The skill re-records "every other ledger pack": a written pack the
    // ledger does not list gets no entry invented for it.
    if (current === undefined && !outdated.has(name)) continue;
    let files;
    if (outdated.has(name)) {
      files = [];
      for (const entry of plan.files ?? []) {
        if (packOf(entry) !== name) continue;
        const op = applied.get(entry.path);
        if (op?.kind === "delete") continue;
        const path = op?.target ?? entry.path;
        const sha = diskHash(path);
        if (sha === undefined) continue;
        files.push({
          path,
          sha256: sha === entry.theirsSha256 || op !== undefined ? sha : null,
        });
      }
    } else {
      const records = byPath(current?.files);
      for (const op of ops) {
        if (packOf(op.entry) !== name) continue;
        if (op.kind === "delete" || op.kind === "rename")
          records.delete(op.entry.path);
        if (op.kind !== "delete")
          records.set(op.target, {
            path: op.target,
            sha256: diskHash(op.target) ?? null,
          });
      }
      files = [...records.values()];
    }
    const present = new Set(files.map((f) => f.path));
    const entry = {
      ...(current ?? {}),
      name,
      installedAt: now,
      via: "update",
      cliVersion: plan.cliVersion,
      manifestSha256: manifestSha256(name) ?? current?.manifestSha256,
      files,
      wiring: current?.wiring ?? { applied: [], skipped: [] },
      dropped: (current?.dropped ?? []).filter(
        (d) => !present.has(typeof d === "string" ? d : d?.path),
      ),
    };
    if (index >= 0) packs[index] = entry;
    else packs.push(entry);
  }
  return { schemaVersion: 1, ...(ledger ?? {}), packs };
}

/**
 * G6, after the apply: every file the update wrote is recorded truthfully.
 * The lock records a written file `installed` with the hash now on disk
 * (unless it is a merge, which is the owner's bytes plus upstream's), and
 * records no deleted file as installed. No ledger entry keeps a hash for a
 * written file that differs from the disk, or lists a deleted one.
 *
 * @param {{repo: string, command: string, lock?: {files?: Array<object>}, ledger?: {packs?: Array<object>}, ops: Array<object>, tree: object}} run
 */
export function checkAppliedRecords({
  repo,
  command,
  lock,
  ledger,
  ops,
  tree,
}) {
  const disk = tree instanceof Map ? tree : new Map(Object.entries(tree));
  const records = byPath(lock?.files);
  const written = new Map();
  const deleted = new Set();
  for (const op of ops) {
    if (op.kind === "delete") deleted.add(op.target);
    else written.set(op.target, op);
    if (op.kind === "rename") deleted.add(op.entry.path);
  }
  const out = [];
  for (const [path, op] of written) {
    const record = records.get(path);
    if (record === undefined || record.status !== "installed") {
      out.push(
        finding(
          "G6",
          repo,
          command,
          `the lock does not record ${path} as installed after the update wrote it`,
        ),
      );
    } else if (!op.merged && record.baseSha256 !== disk.get(path)) {
      out.push(
        finding(
          "G6",
          repo,
          command,
          `the lock's hash of ${path} does not match the file the update wrote`,
        ),
      );
    }
  }
  for (const path of deleted) {
    if (records.get(path)?.status === "installed")
      out.push(
        finding(
          "G6",
          repo,
          command,
          `the lock still records ${path} as installed after the update removed it`,
        ),
      );
  }
  for (const pack of ledger?.packs ?? []) {
    for (const file of pack.files ?? []) {
      if (deleted.has(file.path) && !written.has(file.path)) {
        out.push(
          finding(
            "G6",
            repo,
            command,
            `the ledger still lists ${pack.name}'s ${file.path}, which the update removed`,
          ),
        );
      } else if (
        written.has(file.path) &&
        file.sha256 !== null &&
        file.sha256 !== disk.get(file.path)
      ) {
        out.push(
          finding(
            "G6",
            repo,
            command,
            `the ledger keeps a stale hash for ${pack.name}'s ${file.path} after the update wrote it`,
          ),
        );
      }
    }
  }
  return out;
}

/**
 * G6, the recheck: once the update is applied, a new `--update` plans every
 * file it wrote as `current` (a merged file may be `keep`: it holds the
 * owner's changes). Anything else means the recorded state and
 * the disk disagree, and the owner would be asked about the same file again.
 *
 * @param {{repo: string, command: string, plan: {files?: Array<object>}, ops: Array<object>}} run
 */
export function checkRecheck({ repo, command, plan, ops }) {
  const entries = byPath(plan?.files);
  const out = [];
  for (const op of ops) {
    if (op.kind === "delete" || op.kind === "rename") {
      // A path the update removed must not come straight back.
      const back = entries.get(op.entry.path);
      if (
        back !== undefined &&
        (back.action === "add" || back.action === "take")
      )
        out.push(
          finding(
            "G6",
            repo,
            command,
            `after the update removed ${op.entry.path}, it is planned ${back.action} again ("${back.reason ?? ""}")`,
          ),
        );
      if (op.kind === "delete") continue;
    }
    const entry = entries.get(op.target);
    if (entry === undefined || entry.action === "current") continue;
    // A merge leaves the owner's changes in the file, so the next plan
    // rightly sees a local change on top of the recorded base.
    if (op.merged && entry.action === "keep") continue;
    out.push(
      finding(
        "G6",
        repo,
        command,
        `after the update was applied, ${op.target} is planned ${entry.action} again ("${entry.reason ?? ""}")`,
      ),
    );
  }
  return out;
}
