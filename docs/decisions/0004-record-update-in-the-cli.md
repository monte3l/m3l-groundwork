# The CLI records an applied update; `/customize update` keeps the judgement calls

- **Status:** accepted
- **Date:** 2026-12-12

## Context

`--update` stages an update and `/customize update` applies it. The skill's
last step, Record, then rewrote the lock from `lock-next.json`, moved the base
snapshot forward and re-recorded the installed-packs ledger. That step is
bookkeeping with no judgement in it, yet it was prose a model followed. It
went wrong twice: 1.8.2 had to fix a pack whose files an update changed but
whose ledger entry kept the old hashes, and the replay (M3L-274) and the
model-based tests (M3L-273) each carried their own JavaScript copy of the
rule, read from the skill's text, to check it. Tracker: M3L-276.

## Options

- **Keep the step in the skill.** No new code, but every fix to the rule is a
  prose change checked only by a model of it, and the replay keeps guessing
  which rule a release's skill follows.
- **The skill writes the owner's choices to a file the CLI reads.** Exact,
  but the skill must write a new document correctly, and the CLI still has to
  trust it.
- **A CLI command, `--record-update`, that works out what happened from the
  disk.** After the apply, each file's hash says whether groundwork's copy,
  the owner's copy or a merge is there, and whether a file was deleted or
  moved. The two cases the disk cannot tell apart are flags: `--kept <path>`
  (the owner kept an unchanged file, rather than skipping it) and
  `--skipped <path>` (the owner skipped a file the project changed since
  staging, rather than resolving it).

## Decision

The CLI command. It writes only under `.groundwork/`: the lock, the base
snapshot and the ledger, then it removes `.groundwork/update/`. Before it
writes anything it checks that the plan is for this project and this CLI
release, that the lock has not changed since staging (so the same staging
is never recorded twice), that every staged file it reads still has its
plan hash, and that no file it records as applied still holds conflict
markers. The ledger's wiring for an updated pack is observed from the
project's three wiring files, not reported by the skill. ADR 0002's
"`--update` stages, it never applies" still holds: this command applies no
project file.

## Consequences

The skill's Record step becomes one command plus the two flags, and the
replay and the model-based tests run the real command instead of a copy of
the rule, so all three can no longer drift. The skill must still pass
`--kept` and `--skipped` correctly: the command refuses a flag the disk
contradicts, but cannot detect a missing one. The command must ship in the
same release as the plan it records, so it refuses a plan from another CLI
version. Revisit if the skill gains a choice the disk cannot show, such as a
wiring item the owner kept in a form that differs from both manifests.
