// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * A deterministic model of `/customize update`'s Apply step
 * (`packages/plugin/skills/customize/update.md`, step 8), for the replay's
 * G6 property: apply the staged update the way the skill would, then run
 * the CLI's own `--record-update` (the skill's Record step since ADR 0004)
 * and hold the lock and the pack ledger it wrote to the disk.
 *
 * The skill is prose an agent follows, so the replay cannot run it. This
 * model does not apply pack wiring, refresh `.claude/skills/customize/` or
 * resolve a conflict with the owner; it takes the staged bytes. Like
 * `replay.mjs`, nothing here touches the disk: the runner does the reads
 * and writes.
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
