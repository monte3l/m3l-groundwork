# Registering a present pack writes only the ledger, from the CLI

- **Status:** accepted
- **Date:** 2026-12-10

## Context

`--check-update` and `--update` compare only the packs the installed-packs
ledger lists. Projects set up by hand, or before the ledger existed, have
packs whose files are in the repository but no ledger entry, so their updates
are never reported. The only way to add an entry was `--add-pack <name>
--reinstall` and `/customize add-pack`, which reinstalls the pack's files and
turns every tailored file into a review. Tracker: M3L-238.

## Options

- **Reinstall each pack.** No new code, but it rewrites files the project may
  have tailored, so every pack becomes a review.
- **A `/customize` path that records the pack.** Keeps the ledger written by
  the skill only, but hashing files and listing what is absent needs no
  judgement, and a model following a procedure is a weaker guarantee than code.
- **A CLI flag, `--register-pack <name>`, that writes only the ledger.** It
  hashes the project's current copy of each pack file, lists the absent ones as
  `dropped`, and writes nothing else.

## Decision

The CLI flag. ADR 0001 said to revisit its stage-only rule for an install that
needs no judgement, and registering is such a case: it installs nothing and
writes no project file, only `.groundwork/installed-packs.json`, as fresh mode
already does for `--pack`. Recording the current hashes, with the running
CLI's version, means a tailored file shows as a local change in a later
update instead of being replaced. A file of the pack that the project does not
have is recorded as `dropped`, the ledger's existing word for a file left out
on purpose, so `--list-packs` reports the pack installed rather than damaged
and no new status is needed.

## Consequences

The ledger now has two CLI writers, fresh mode and `--register-pack`, beside
`/customize`. Registration does not judge the pack's wiring: every wiring item
is recorded as skipped with that reason. A pack registered from files of an
older release is compared against the running release's templates, so its
untouched files read as local changes too; an update then keeps them rather
than replacing them. Revisit if that proves noisy: the CLI could instead
record the newest release whose pack files match.
