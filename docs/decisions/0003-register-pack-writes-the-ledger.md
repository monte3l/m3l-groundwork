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
already does for `--pack`. Recording the current hashes, with the release
they came from (see the amendment below), means a tailored file shows as a local change in a later
update instead of being replaced. A file of the pack that the project does not
have is recorded as `dropped`, the ledger's existing word for a file left out
on purpose, so `--list-packs` reports the pack installed rather than damaged
and no new status is needed.

## Consequences

The ledger now has two CLI writers, fresh mode and `--register-pack`, beside
`/customize`. Registration does not judge the pack's wiring: every wiring item
is recorded as skipped with that reason. A pack registered from files of an
older release was at first compared against the running release's
templates, so its untouched files read as local changes and an update kept
them rather than replacing them.

**Amended (M3L-270).** That proved wrong in practice, so the entry's
`cliVersion` is now the release whose recorded pack hashes match the most of
the project's copies: the running version when it matches as many, when
nothing matches, or when the template history cannot be used (each said in the
command's output), else the oldest release with the top score, as `--update`'s
base inference picks. An update then compares the pack from that release, so
untouched older copies are replaced and tailored ones still read as local
changes.
