# Glossary

Plain-English definitions of the terms this repository's docs use most.
Each entry is one sentence; an optional "In this repo:" line points at
where the concept actually lives. Link to a specific entry with
`docs/glossary.md#term` (for example, `docs/glossary.md#hub-and-spoke`).

One canonical term is used per concept throughout these docs: "guidance
sweep" (not "guidance pass"), "gate" for one check, "group" for one of the
five `pnpm verify` buckets, and "lane" for the CI job that runs a group.

### Add-pack plan

The `plan.json` that `m3l-groundwork <dir> --add-pack <name>` writes last into
`.groundwork/add-pack/<name>/`, recording the project's origin, the pack's
installation status, file conflicts, wiring observations, required paths and
caps, for `/customize add-pack` to install the staged pack from.
In this repo: `packages/cli/src/add-pack.ts`; see [`README.md`](../README.md#two-modes).

### Adopt mode

The CLI mode used when it's pointed at a directory that already looks like
an existing project: it only reads the project and writes a report, never
edits a project file.
In this repo: `packages/cli/src/mode.ts`; see [`README.md`](../README.md#two-modes).

### Agent (spoke)

A separate Claude Code agent dispatched to do one bounded piece of work --
writing tests, implementing code, reviewing a diff -- with its own tools and
context, reporting back to whoever launched it.
In this repo: `.claude/agents/`; see [`CLAUDE.md`](../CLAUDE.md#agent-operating-model).

### Base snapshot

The pristine, token-substituted bytes of every file groundwork installed,
stored at `.groundwork/base/<path>.base` and tracked in git, so an update can
tell an upstream change from a local edit ([ADR 0002](decisions/0002-update-stages-three-way.md)).
In this repo: `.groundwork/base/`, written at bootstrap by `packages/cli/src/record-bootstrap.ts`.

### Baseline

Short for `templates/core`: the exact set of files -- toolchain config, CI
workflows, Claude Code harness -- that a fresh bootstrap writes into a new
project.
In this repo: `templates/core/`.

### Bundled dependency

A dependency whose code ships inside another package's own tarball, so
overrides and audit fixes in the consuming project's lockfile cannot change
it; a lockfile marks one `inBundle`.
In this repo: the pinned npm's bundled packages, in
[`docs/security-review.md`](security-review.md#advisories-in-the-pinned-npm-release-tools-lockfiles).

### Cap

A hard upper limit on how many of something (agents, skills, hooks, CI
workflows, root `package.json` scripts) the baseline may ship, so it stays
small enough for a person to actually read.
In this repo: `packages/cli/src/caps.ts`.

### Changeset

A small file describing a user-visible change and its semver bump, added to
a pull request and later consumed to write the changelog and bump the
version.
In this repo: none since the CLI moved to release-please, which reads
Conventional Commits instead. The `publishing` pack still ships Changesets to
the projects it is installed into.

### Claude Code

Anthropic's command-line coding agent: it runs Claude in your terminal or
editor, with tools to read files, edit them, and run commands on your
behalf.
See: [Claude Code documentation](https://docs.claude.com/en/docs/claude-code/overview).

### Claude Code plugin / marketplace

A plugin is a packaged bundle of skills and commands that Claude Code can
install; a marketplace is a registry (here, the central `monte3l/m3l-plugins`
catalog, which pins this plugin to a CLI release tag) that Claude Code installs
a plugin from. In this repo: `packages/plugin/`; the marketplace itself lives
in `monte3l/m3l-plugins`.

### Commit marker

The file whose presence means a multi-file write finished: adopt mode
deletes any old `inventory.json` first and writes it last, atomically, so a
`.groundwork/` directory without one marks an interrupted run.
In this repo: [`CLAUDE.md`](../CLAUDE.md#architecture-notes), the adopt mode
contract; `packages/cli/src/main.ts`.

### /customize

The Claude Code skill this project ships as its adaptive phase: for a fresh
bootstrap it interviews you, for an adopted project it first reconciles a
survey against your real repo, and either way it then runs a live guidance
sweep.
In this repo: `packages/plugin/skills/customize/`.

### DCO

Short for Developer Certificate of Origin: a sign-off line
(`Signed-off-by: ...`, added automatically by `git commit -s`) that
certifies you wrote the change, or otherwise have the right to submit it
under the project's license.
See: [developercertificate.org](https://developercertificate.org/).

### dist-tag

An npm label (such as `latest`, `rc`, or `next`) that points at one
specific published version, so `npx package@tag` resolves to that version
without naming it explicitly.
In this repo: the CLI ships on `latest`; its `1.0.0-rc.N` releases were on `rc`.

### Dynamic analysis

Testing a program by running it on generated input and watching how it
behaves, which is what the OpenSSF Best Practices Gold criterion of the same
name asks for before a release -- as opposed to static analysis, which reads
code without running it.
In this repo: [`docs/security-review.md`](security-review.md#dynamic-analysis)
and [`SECURITY.md`](../SECURITY.md#dynamic-analysis).

### Fresh mode

The CLI mode used when the target directory is empty or missing: it writes
the full baseline, runs `git init`, installs any requested pack, and ends
with `pnpm install`.
In this repo: `packages/cli/src/mode.ts`.

### Gate

One individual check that can pass or fail -- for example, a single ESLint
run, or the harness grader -- as opposed to a whole verify group.
In this repo: `bin/lib/verify-steps.mjs`.

### Gate-lane-parity

A structural check in the toolchain grader that scrapes `ci.yml` and
`lefthook.yml` as text and fails if either names a verify step directly or
matrices the lanes, so a new gate joins every lane without a YAML edit.
In this repo: `gate-lane-parity` in `packages/cli/src/toolchain/rules.ts`;
see [`.claude/rules/ci.md`](../.claude/rules/ci.md).

### Guidance sweep

A live pass, run by `/customize`, over current official TypeScript and
Anthropic sources, that checks a bootstrapped or adopted project against
upstream recommendations as they stand today rather than when this repo
last shipped.
In this repo: the `typescript-guidance` and `harness-guidance` skills.

### Harness

The Claude Code configuration installed into a project: its agents,
skills, hooks, rules, and `settings.json`.
In this repo: `templates/core/.claude/`.

### Hook

A script Claude Code runs automatically around a tool call or event --
for example, blocking a disallowed file write -- rather than something
Claude decides to run on its own.
In this repo: `templates/core/.claude/hooks/`.

### Hub-and-spoke

An operating model where one "hub" agent plans and delegates, and separate
"spoke" agents each do one bounded task and hand their results back, rather
than one agent doing everything itself.
In this repo: [`CLAUDE.md`](../CLAUDE.md#agent-operating-model).

### Inventory

The JSON file adopt mode writes recording what its survey found, plus the
harness and toolchain grades, so `/customize` can act on it later.
In this repo: `.groundwork/inventory.json`.

### Ledger

The `.groundwork/installed-packs.json` file that `/customize` writes after it
installs a pack (through `/customize add-pack` or adopt Round 1), recording
each pack's installed files and their hashes, the wiring applied and skipped,
and how it was installed; it is tracked in git. The CLI writes an entry only
for a pack fresh mode installed with `--pack`, or one `--register-pack`
recorded from files already present.
In this repo: the `pack-install.md` step of `/customize`, read by
`packages/cli/src/pack-installation.ts`, and written by
`packages/cli/src/record-bootstrap.ts` and `packages/cli/src/register-pack.ts`.

### Lock

The `.groundwork/groundwork.lock.json` file that records which release
installed the project's files and each file's pristine hash and status, so an
update has a base to merge against. It is tracked in git, written by fresh
mode at bootstrap ([ADR 0002](decisions/0002-update-stages-three-way.md)).
In this repo: `packages/cli/src/lock.ts`, written by `packages/cli/src/record-bootstrap.ts`.

### OIDC

Short for OpenID Connect: a protocol that lets a GitHub Actions job prove
its identity to another service (such as npm) without a stored, long-lived
secret.
In this repo: used for npm trusted publishing in `release.yml`.

### OpenSSF Scorecard

An automated OpenSSF check that scores a repository's supply-chain hygiene
(pinned dependencies, branch protection, token permissions) and publishes the
results.
In this repo: `.github/workflows/scorecard.yml`; accepted findings are listed
in [`SECURITY.md`](../SECURITY.md#accepted-openssf-scorecard-findings).

### Pack

An optional bundle of extra files -- an agent, a hook, a gate -- installed
on top of the baseline, for projects that want more than the capped
default.
In this repo: `templates/packs/`.

### Parity test

A test that runs two supposedly-identical implementations against the same
input and asserts they agree, so the two copies can never silently drift
apart.
In this repo: `packages/cli/tests/harness/harness-parity.test.ts`,
`packages/cli/tests/toolchain/toolchain-parity.test.ts`.

### Property-based testing

A test style where a library such as `fast-check` generates many inputs
across a function's whole domain and checks that a stated property always
holds, instead of an example-based test asserting one hand-picked input and
output.
In this repo: the `*.property.test.ts` files in `packages/cli/tests/`, for
example `jsonc.property.test.ts`.

### Provenance

A cryptographically verifiable record of exactly which build -- which
workflow run, which commit -- produced a published artifact.
In this repo: npm provenance plus a Sigstore build-provenance attestation on
every release; see [`SECURITY.md`](../SECURITY.md#verifying-releases).

### rc

Short for release candidate: a prerelease version believed ready for a
stable release but not yet declared stable.
In this repo: the CLI's `1.0.0-rc.N` versions, shipped on the `rc`
dist-tag before `1.0.0`.

### Red/green

The test-driven loop the spokes follow: `test-author` writes tests that fail
for the right reason (red), then `code-implementer` writes the minimal code
to make them pass (green) and refactors.
In this repo: [`CLAUDE.md`](../CLAUDE.md#agent-operating-model).

### REUSE

A convention from [reuse.software](https://reuse.software) for stating the
copyright and license of every file; a file that cannot or should not carry
an inline header is covered by an annotation in a `REUSE.toml` file instead.
In this repo: [`REUSE.toml`](../REUSE.toml), gap-checked by
`bin/check-license-headers.mjs`.

### Rubric finding

A grader result that reflects a stylistic or best-practice judgment call
rather than an objective defect; it warns but never fails the gate.
In this repo: the harness and toolchain graders.

### Skill

A packaged set of instructions Claude Code can load for a particular task
-- for example, `/customize` or `typescript-guidance` -- invoked by name or
by a matching trigger.
In this repo: `templates/core/.claude/skills/`.

### SPDX header

A comment near the top of a source file carrying two machine-readable lines,
`SPDX-FileCopyrightText` and `SPDX-License-Identifier`, that state who owns
the file and under which license.
In this repo: required on every tracked `.ts`/`.mjs`/`.js`/`.sh`/`.yml`/`.yaml`
file outside `templates/**`; see `bin/check-license-headers.mjs`.

### Staged baseline

Adopt mode's inert copy of the baseline additions, written under
`.groundwork/baseline/` with a `.staged` suffix so no project tool can
discover the files as live source; `/customize` strips the suffix on install.
In this repo: [`CLAUDE.md`](../CLAUDE.md#architecture-notes), the adopt mode
contract; `inventory.stagedBaseline` in `.groundwork/inventory.json`.

### Staged publish

An npm publish mode where a version is uploaded but held back, requiring a
separate, manually approved step (`npm stage approve`) before it becomes
installable.
In this repo: see [`CLAUDE.md`](../CLAUDE.md#releases), "Staged, not
direct."

### Structural finding

A grader result describing an objective defect -- a missing required file,
a broken reference -- as opposed to a rubric finding; it fails the gate.
In this repo: the harness and toolchain graders.

### Subagent

See [Agent (spoke)](#agent-spoke) above -- the two terms name the same
thing in this project's docs.

### Survey

Adopt mode's read-only pass over an existing project: it records
verifiable facts (which files exist, their content, which keys are set)
without judging what they mean.
In this repo: `packages/cli/src/survey/`.

### Template history

The file shipped in the CLI tarball that records, for every past release, the
hash of each file in `templates/core` and `templates/packs`, so a project with
no lock can still find its base offline ([ADR 0002](decisions/0002-update-stages-three-way.md)).
In this repo: `packages/cli/data/template-history.json`, generated by `bin/build-template-history.mjs`.

### Trusted publishing

An npm feature that lets one specific CI workflow publish a package via
OIDC, with no npm token stored anywhere.
In this repo: `release.yml`'s `publish` job.

### Update plan

The `plan.json` that `m3l-groundwork <dir> --update` writes last into
`.groundwork/update/`, recording for every managed file its base, ours and
theirs hashes and the action (take, keep, merge, conflict, add, delete, rename
or review), for `/customize update` to apply from the staged copy. Planned in
[ADR 0002](decisions/0002-update-stages-three-way.md).
In this repo: `packages/cli/src/update.ts` (planned).

### Verify group

One of the five fixed buckets (`format`, `lint`, `typecheck`, `build`,
`test`) that `pnpm verify` runs, each made up of one or more gates.
In this repo: `bin/lib/verify-steps.mjs`.

### Verify lane

A CI job that runs exactly one verify group -- for example, the `lint`
lane runs `node bin/verify.mjs --group lint`.
In this repo: `.github/workflows/ci.yml`.
