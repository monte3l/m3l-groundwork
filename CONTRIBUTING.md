# Contributing

This is a single-maintainer project. External contributions are welcome as
**issues** -- open one for a bug, a question, or a proposed change. Pull
requests are collaborators-only (see "Workflow" below): open an issue first,
and if it turns into code a collaborator will implement it, referencing
your issue, or invite you as a collaborator for that change. This policy
was added after a low-signal account opened several PRs that had the shape
of automated "good first issue" farming; it isn't a judgment on any
individual contributor. For how the project is organized -- the two
phases, the packages, what lives where -- start with
[`docs/architecture.md`](docs/architecture.md); it's written for a human
reading the project rather than editing it. [`CLAUDE.md`](CLAUDE.md) is the
deeper, exhaustive reference, but it's written for Claude Code agents
working in this repo, so expect a different register and a lot more detail
than you need for a first PR.

## Prerequisites

- **Node 22.13+**. `.node-version` (26, the Active LTS) is the authority;
  `check:node-version` gates any drift from it in CI, and CI also runs Node 24
  and 22.
- **pnpm**, pinned via the `packageManager` field in `package.json` --
  install a matching version with [Corepack](https://nodejs.org/api/corepack.html)
  or your own package manager.
- **A GPG signing key**, configured for commit signing. `main`'s branch
  ruleset requires every commit to be signed; see GitHub's guide on
  [signing commits](https://docs.github.com/en/authentication/managing-commit-signature-verification/signing-commits)
  if you haven't set one up before.
- **A DCO sign-off** on every commit. This just means adding a
  `Signed-off-by:` trailer certifying you have the right to submit your
  change -- `git commit -s` adds it for you. See "Developer Certificate of
  Origin" below.
- **Two-factor authentication (2FA) on your GitHub account.** The `monte3l`
  organization requires it for anyone who can push to this repository or
  read a private vulnerability report -- see "Account security" below.

## Setup

```bash
git clone https://github.com/monte3l/m3l-groundwork.git
cd m3l-groundwork
pnpm install
pnpm prepare   # installs lefthook git hooks
```

If you work with Claude Code, `.claude/settings.json` enables the
`claude-plugins-official` plugins this repo relies on (`typescript-lsp`,
`context7`, `github` and others) for everyone at project scope. The `m3l-*`
plugins from the `monte3l` marketplace are personal tools and stay out of
that file. To use one, install it for your clone only:

```bash
claude plugin marketplace add monte3l/m3l-plugins   # once per machine
claude plugin install <name>@monte3l --scope local
```

That enables it in `.claude/settings.local.json`, which Claude Code
configures git to ignore when it creates the file, so it stays out of
commits.

## Before opening a PR

Run `pnpm verify` -- it's the same aggregator `lefthook`'s `pre-push` hook
and every CI lane run, keyed by group (`format`/`lint`/`typecheck`/`build`/
`test`). If your change touches `packages/cli/src/`, `templates/core/`, or
`packages/plugin/skills/customize/`, also run `pnpm test:e2e` -- it's the
real acceptance test and has caught real bugs unit tests missed (see
[`CLAUDE.md`](CLAUDE.md#testing)). "Test environments and how tests run"
below lists where each kind of test runs and what triggers it.

- **Conventional Commits**, enforced by the `commit-msg` hook. This is the
  same convention `templates/core` emits into every bootstrapped project.
- **Signed commits** -- `main`'s branch ruleset requires them (see
  "Prerequisites" above).
- **A DCO sign-off trailer** on every commit -- `git commit -s`, or add
  `Signed-off-by: Your Name <you@example.com>` yourself. The `commit-msg`
  hook rejects a commit without one; see "Developer Certificate of Origin"
  below.
- **A Conventional Commit type that matches the change.** The type is the
  release: `feat` is a minor release, `fix` a patch, `!` or a
  `BREAKING CHANGE:` footer a major one, and `docs`, `test`, `chore`, `ci`
  and `refactor` release nothing. A user-visible change to the CLI, a
  template or the plugin needs `feat` or `fix`; see
  ["Releasing"](#releasing) below.
- **Add a `Co-Authored-By:` trailer** if an AI assistant substantially
  helped write the commit.

## Test environments and how tests run

Tests use [Vitest](https://vitest.dev). There are three kinds, and each runs
on your machine and in CI.

| Kind           | Files                                                       | What it checks                                                                                                                                                       | Command         |
| -------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Unit           | `*.test.ts`                                                 | The CLI's modules, both harness and toolchain graders, the plugin's maps, and the baseline's structural contracts (caps, `domain-map.ts` coverage, dotfile escaping) | `pnpm test`     |
| Property-based | `*.property.test.ts` ([fast-check](https://fast-check.dev)) | Parsers and boundary functions over generated input, and the harness grader's frontmatter parser against its emitted JavaScript twin. Part of `pnpm test`            | `pnpm test`     |
| End-to-end     | `*.e2e.test.ts`                                             | The built CLI bootstraps and adopts real projects, runs `pnpm install` and `pnpm verify` inside them, and the packed tarball runs from outside the repository        | `pnpm test:e2e` |

End-to-end tests are slow, run one file at a time, and touch the network (real
`pnpm install`s), so `pnpm test` leaves them out. Run them when your change
touches `packages/cli/src/`, `templates/core/` or
`packages/plugin/skills/customize/`.

### Real-world replay

`pnpm replay -- --candidate <x.y.z | latest | path/to.tgz>` runs a CLI
tarball against pinned snapshots of real projects (`bin/replay-snapshots.json`,
one commit each) through `--list-packs`, `--check-update`, `--register-pack`
and `--update --fetch-base`. It checks what each command did against these
properties and diffs the per-file plan against the published release
(`--baseline`, default `latest`; `none` skips it):

| Property | Checks                                                                                                                     | Severity |
| -------- | -------------------------------------------------------------------------------------------------------------------------- | -------- |
| G1       | A command writes only inside its contract                                                                                  | Critical |
| G2       | No refusal or crash on a valid project, and every command classifies it alike                                              | Blocking |
| G3       | A fresh project from every recorded release upgrades to the candidate with no refusal, crash or false record               | Blocking |
| G4       | Lock and ledger records the run wrote match the disk                                                                       | High     |
| G5       | No release's unchanged copy is kept while upstream changed it                                                              | High     |
| G6       | Once the staged update is applied, lock and ledger match the disk, and a new `--update` plans every written file `current` | High     |
| G7       | A second run reports the same result, and applying a second time changes nothing                                           | Other    |
| G8       | The plan differs from the baseline's (each difference needs a reason)                                                      | Info     |

For G6 the replay applies each staged update itself, in a copy of the
snapshot, the way `/customize update` would: once with the defaults, and once
answering yes wherever the skill would ask (groundwork's copy, or the merged
bytes for a merge). The skill's Apply step is prose an agent follows, so the
replay carries a model of it (`bin/lib/replay-apply.mjs`); its Record step is
the candidate CLI's own `--record-update`, which the replay runs after the
apply. The model does not apply pack wiring, refresh
`.claude/skills/customize/` or resolve a conflict with the owner. In the recheck, a merged file may plan `keep`, and
"already up to date" passes. Each policy's copy is removed after its run.
After the apply, the project records the candidate's own version, which npm
does not have yet on the release pull request. So the candidate's recheck runs
with a shim `npm` first on PATH (`bin/lib/replay-npm-shim.mjs`), which serves
`npm pack @monte3l/groundwork@<candidate version>` from the candidate tarball
and passes every other call to the real npm. The baseline's recheck uses the
real npm.

For G3 the replay bootstraps fresh projects with each recorded release's own
CLI, downloaded from npm: one bare, and one with every pack that release had.
The releases are the ones in `packages/cli/data/template-history.json`, up to
the candidate's version. Each project then goes through the same commands and
applies as a snapshot, and a G2, G4, G5 or G6 failure there is reported as G3,
with the original property in the message. Each project is staged twice:
once as is, and once with `--plugin-installed`. The first must remove no guard
and no `/customize` file, the second must leave none behind in a bare project
that has a lock, and neither may leave a registered hook without its file.
Because nobody edited these projects, G3 also fails a plan that sees an owner's change in one (a conflict, a review or
a merge), except in the files releases before 1.6.0 kept no base for. It holds the whole lock and ledger to the disk after the apply, not only
the files the update wrote, fails a record that vanished, and fails an "already
up to date" when a template did change since that release. A G1 or G7 finding keeps its own property. A
recorded release that npm does not have is listed as skipped. The prereleases
before 1.0.0 are not in the template history, so they are not covered, and
neither is an adopted project of each release. `--releases <x.y.z,x.y.z>`
limits the upgrades and `--releases none` skips them; `--repos none` runs only
the upgrades.

It exits 1 on any critical, blocking or high finding and writes
`report.md` and `report.json` to its work directory (`--work`, default
`<tmp>/m3l-replay`). It clones from GitHub and downloads from npm, so it is
not part of `pnpm verify`. To replay the checkout, run `pnpm build` and
`pnpm --filter @monte3l/groundwork pack --pack-destination <dir>` first,
and give the tarball's absolute path (pnpm runs the script from the
repository root). A setup failure, or a run where no snapshot was replayed,
exits 2.
A snapshot whose lock records a newer base than the candidate is skipped,
because an older CLI refuses it by design. When you move a pin, check the
snapshot's `origin` again: it is the ground truth the replay holds every
command to.

`bin/replay-known.json` lists findings already filed and accepted for a
while: each entry names the `property`, `repo` and `command` (and optionally
text the message must contain), a `tracker` key and an `until` date. A
matching finding is reported as `known` and does not fail the run. After its
`until` day the entry matches nothing, so the finding fails again; an entry
that matched nothing is named in the report. Remove the entry with the fix.
An invalid file is a setup failure (exit 2), and `--known none` ignores it.

CI runs the replay in two places. `replay.yml` packs the checkout and replays
it against the release on npm on the release pull request, on every pull
request in the merge queue, and nightly on `main`; its `Replay` job is the one
status to require, and every other pull request reports success without
replaying. `release.yml`'s `replay` and `soak` jobs run on the exact tarball
`pack` built, and `publish` waits for both. The replay reads GitHub and npm,
so an outage there fails the run: re-run it rather than add a known entry.

### Mutation testing

`mutation.yml` runs StrykerJS (`tools/mutation/stryker.config.mjs`) every
night on `main` over the update path: `update-*.ts`, `lock.ts`,
`register-pack.ts` and `pack-installation.ts` in `packages/cli/src`. A
surviving mutant is a change to that code that no test noticed. The job
summary gives the score and lists every survivor by file, line and mutator,
and the HTML report is the `mutation-report` artifact.

It only reports. It never runs on a pull request, it is not a required
check, and a low score never fails it. The Actions cache carries Stryker's
incremental file between nights, so a run retests only the mutants whose code
or tests changed; the first run, or one after the cache expires, retests all
of them and takes a few hours. To run it locally, install the pinned version
with `npm ci --ignore-scripts` in `tools/mutation`, then run
`tools/mutation/node_modules/.bin/stryker run tools/mutation/stryker.config.mjs`
from the repository root and read `reports/mutation/mutation.html`.

### Where they run and what triggers them

| Environment                                                                  | What runs                                                                                                                              | Trigger                                                                                                   |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Your machine (Linux or macOS), Node from `.node-version` (26)                | Any command above. `lefthook`'s `pre-push` runs the `format`, `lint`, `typecheck`, `build` and `test` groups, not the end-to-end tests | Manual; `pre-push` on `git push`                                                                          |
| GitHub-hosted `ubuntu-latest`, Node from `.node-version`                     | All five `pnpm verify` groups, one job each, the end-to-end tests, and the `dco` check                                                 | Every push to `main` and every pull request against it                                                    |
| GitHub-hosted `macos-latest`, Node from `.node-version`                      | The end-to-end tests, with the same command as the Linux job                                                                           | The same                                                                                                  |
| GitHub-hosted `ubuntu-latest`, Node's newest stable release (`>=26`)         | A full `pnpm verify` and the end-to-end tests, to catch a break before that line becomes the next LTS                                  | The same                                                                                                  |
| GitHub-hosted `ubuntu-latest`, Node's previous LTS line (`lts/-1`)           | A full `pnpm verify` and the end-to-end tests, to prove the published `engines` floor (`>=22.13`) still works                          | The same                                                                                                  |
| GitHub-hosted `ubuntu-latest`, the LTS line before that (`lts/-2`, Node 22)  | The same, until Node 22 reaches end of life on 2027-04-30                                                                              | The same                                                                                                  |
| The release tarball on `ubuntu-24.04`, `ubuntu-24.04-arm` and `macos-latest` | `bin/soak.sh` against the packed tarball or the registry artifact, not the checkout. This is the only run on Linux arm64               | Every release, before publish (`release.yml` calls `soak.yml`); manual for a dist-tag or an exact version |
| GitHub-hosted `ubuntu-latest`, Node from `.node-version`                     | The real-world replay (`replay.yml`) of the packed checkout against the release on npm                                                 | The release pull request, every pull request in the merge queue, and nightly on `main`                    |
| GitHub-hosted `ubuntu-latest`, Node from `.node-version`                     | Mutation testing (`mutation.yml`) of the update path's modules, report only (see "Mutation testing" above)                             | Nightly on `main`, and by hand                                                                            |
| Windows                                                                      | Nothing. Fresh mode refuses to run there (Linux and macOS only), and no test run covers Windows                                        | None                                                                                                      |

A documentation-only pull request (every changed path under `docs/` or a
root-level `*.md`) skips the work of the two end-to-end jobs and the
Node-current job; they still report success, so the required check does not
wait on them.

### Reading the results

- **`pnpm test`** fails the run on any failing test. `pnpm test:coverage`, which
  is what `pnpm verify` runs, adds a gate on `packages/*/src`: at least 90%
  statements and lines and 80% branches and functions, **per file**. A file under
  the bar fails the run even when the total looks fine. The terminal prints the
  table and `coverage/` holds the HTML report.
- **`pnpm test:e2e`** failing usually means a project the CLI emitted, or the
  packed tarball, stopped working. Read the first failing test's output: it
  names the project directory and the command that failed. Each test may take up
  to five minutes.
- **In CI**, each job is its own check. `verify` is the one the `main` ruleset
  requires, and it fails when any lane did not succeed, so a red `verify` means
  one of the jobs above is red. To reproduce a lane locally, run
  `node bin/verify.mjs --group <format|lint|typecheck|build|test>`; for the
  end-to-end jobs, `pnpm build` and then `pnpm test:e2e`.

## Developer Certificate of Origin

By signing off a commit (`git commit -s`), you certify the
[Developer Certificate of Origin](https://developercertificate.org/): that
you wrote the change, or otherwise have the right to submit it under this
project's license. This is enforced locally by `commitlint.config.js`'s `trailer-exists` rule,
run through the `commit-msg` hook (`bin/lint-commit.mjs`). The rule alone skips
the message kinds commitlint ignores by default (merge, revert, fixup!,
squash!, amend!, semver release subjects), so the hook re-checks those itself:
a local `git merge`, `git revert` or `git commit --fixup`/`--squash` needs
`--signoff` (or `-s`) too. The trailer must also carry a non-empty value, and
`git` must be on `PATH`, because the check runs `git interpret-trailers`.

CI enforces it too, so skipping the hook does not skip the check. The `dco`
job (a lane the required `verify` check waits on) fails a pull request when
any commit it adds lacks a `Signed-off-by: Name <email>` trailer whose email
is that commit's author or committer email. Merge commits are skipped, and so
are the commits of `dependabot[bot]`, but only
in a pull request that bot itself opened. To fix a failure, run `git commit --amend -s --no-edit` for the
last commit, or `git rebase --signoff <base>` for several, and force-push your
own branch. The job reads the commits a PR adds, not the commit GitHub writes
when it squash-merges, so
[`pull_request_template.md`](.github/pull_request_template.md)'s checklist still
asks for it as well.

## Coding standards

- **TypeScript**: `strict` plus the extra flags in `tsconfig.base.json`
  (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `verbatimModuleSyntax`, and others -- see the file's own comments).
- **ESLint**: `eslint.config.js`'s flat config, built on
  `typescript-eslint`'s `recommendedTypeChecked` plus this repo's own rules
  (no `any`, no floating promises, exhaustive `switch`, `.js` extensions on
  relative imports, named exports only). `pnpm lint` runs with
  `--max-warnings 0` -- a warning fails the gate the same as an error.
- **Prettier**, for everything, including Markdown and JSON.
- **Conventional Commits** for every commit message (see above).

All four are enforced by `pnpm verify`, the pre-commit/pre-push hooks, and
CI -- there's no separate style review, the tooling is the standard.

## Account security

The `monte3l` GitHub organization requires two-factor authentication for
every member -- changing this repository, or accessing a private
vulnerability report, isn't possible without it. Use an authenticator app
(TOTP) or a hardware security key, not SMS: GitHub supports TOTP directly,
and an SMS-based second factor is unencrypted and doesn't meet this
project's own bar (see the badge's `secure_2FA` criterion). The same applies
to the npm account behind `npm stage approve` during a release -- see
[`CLAUDE.md`](CLAUDE.md#releases).

## Workflow

Every change lands through a pull request -- nobody, maintainer included,
can push directly to `main` (see [`CLAUDE.md`](CLAUDE.md#git-workflow)).

> [!IMPORTANT]
> Pull request creation is collaborators-only. If you don't already have
> collaborator access, open an issue instead (see "Small tasks for
> newcomers" below) -- GitHub will refuse to create the PR otherwise.

Branch off `main`, keep the PR focused, and make sure CI's `verify`
aggregator, Dependency Review, CodeQL, Gitleaks, DCO sign-off and Commit lint
are all green before asking for a merge -- `Secret scan` (Betterleaks) and
`Scorecard` also run, but aren't required checks. `Replay` is required too, but
it does its work in the merge queue and on the release pull request. A pull request merges through the
queue, which tests it on top of `main`, so your branch need not be up to date.

## Code review

Every pull request needs one approval from someone with write access who is
not its author, so an owner's pull request needs the other owner. A patch or
minor Dependabot update is approved by the auto-merge App instead. The
repository's review agents are run over the diff first, but they do not replace
a person. There is no automated PR-review workflow at the moment: it was removed
until Anthropic fixes the Claude Code Action's silent no-post bug. What review
checks:

- **Correctness**: the change does what it says, and new functionality or a
  bug fix comes with tests (see "Scope of a PR" below).
- **Error handling**: no silently swallowed error, no unchained `cause`, no
  optional-chaining that masks a failure that should surface.
- **Security**: input validation at any new boundary, no new runtime
  dependency added without strong justification (see
  [`CLAUDE.md`](CLAUDE.md#architecture-notes)), no new network call, no
  secret written to disk.
- **Documentation drift**: `CLAUDE.md`, `README.md`, and any other doc the
  change touches stay in sync with the code in the same PR.
- **Process**: a commit type that matches the change, DCO sign-off, and
  a signed commit (see "Before opening a PR" above).

A PR merges once every required CI check is green and every review thread is
resolved, and it has the approval described above. This project is honest that
it does not yet meet the badge's `two_person_review` criterion, which counts
changes and most of the history predates the approval rule -- see
[`GOVERNANCE.md`](GOVERNANCE.md#bus-factor).

## Small tasks for newcomers

Issues labeled [`good first issue`](https://github.com/monte3l/m3l-groundwork/labels/good%20first%20issue)
or [`help wanted`](https://github.com/monte3l/m3l-groundwork/labels/help%20wanted)
are scoped for a first-time or casual contributor -- not necessarily new
functionality; documentation, an added test case, or a small, well-defined
fix all count. If nothing currently open looks approachable, ask in a new
issue and it'll get labeled appropriately. Since pull request creation is
collaborators-only (see "Workflow" above), pick up one of these by commenting
on the issue with your proposed approach -- the maintainer will either
implement it referencing your comment, or add you as a collaborator so you
can open the PR yourself. What an owner checks before granting access is in
[`GOVERNANCE.md`](GOVERNANCE.md#granting-access).

## Scope of a PR

- **New functionality MUST come with tests.** A change to
  `packages/cli/src/` or `packages/plugin/src/` that adds behavior needs
  tests covering it (see `CLAUDE.md`'s "Testing" and coverage-gate notes).
- **A bug fix MUST add a regression test** that fails against the old code
  and passes against the fix -- not just a fix with no test proving the bug
  is gone.
- A change to `templates/core/` is a change to what every future
  bootstrapped project gets -- it needs `pnpm test:e2e`. If it adds or
  removes a `.claude/` agent, skill, hook, CI workflow, or root
  `package.json` script, the baseline's caps must still hold -- these are
  counted by tests around `packages/cli/src/caps.ts` (`pnpm test`, part of
  `pnpm verify`'s `test` group), not by `pnpm check:harness` or
  `pnpm check:toolchain` -- those two grade the harness and toolchain
  against a rubric, a separate concern from the raw counts.
- A new file under `templates/core/` must be claimed by
  `packages/plugin/src/domain-map.ts`'s glob lists, or
  `domain-map.test.ts` fails on purpose.

## Releasing

`@monte3l/groundwork` follows the organisation's release baseline
([`monte3l/.github`](https://github.com/monte3l/.github/blob/main/blueprint/README.md#releases))
and is published to npm through trusted publishing (no stored token).
release-please reads the Conventional Commits that landed on `main` and keeps
one release pull request open with the version bump and the changelog.
Merging it tags the commit and creates a draft GitHub Release. The workflow
then runs the full gate, attests the tarball and its SBOM, attaches both to
the draft, stages the package on npm with provenance and publishes the
release. A maintainer still has to approve the staged version (2FA, via
`npm stage approve`) before it's actually installable, npm's own recommended
flow for trusted publishers.

A commit counts toward a release when it changes a file that ships (the CLI,
the templates or the plugin), so the commit type decides the version. A
`feat` or `fix` that touches only files outside the package, such as `docs/`
or `.github/`, releases nothing; `release-please-config.json` lists those
directories under `exclude-paths`.

`@monte3l/groundwork-plugin` is never published to npm, and this repo ships
no marketplace manifest. The central `monte3l/m3l-plugins` marketplace lists
it, pinned to a CLI release tag and its commit, so a plugin-only change is
**not** live when it lands on `main`. It reaches marketplace users after the
next release (tag `@monte3l/groundwork@X.Y.Z`) **and** a pin-bump PR in
`monte3l/m3l-plugins`, which a published release opens by itself. The plugin's
`plugin.json` version is written by release-please together with the CLI's,
for display.

The full design -- why staging is a separate gate from npm's own 2FA step,
the one-time setup it depends on, and the GitHub App used for the version
PR -- is in [`.claude/rules/releases.md`](.claude/rules/releases.md);
[`CLAUDE.md`](CLAUDE.md#releases) summarises it.

## Release QA

`pnpm verify` and `pnpm test:e2e` prove the CLI against fixtures. They do not
prove it against the real projects that run it, and the bugs that reached a
release so far were found there. The release pipeline now replays and soaks
the packed tarball before `publish` (see "Real-world replay"). The manual
canary below stays as the reviewer's own check before approving `release`.

### Severity rubric

Every bug in the CLI, the templates or the `/customize` plugin gets one of
these severities. Only the first three block a release: a release with an
open Critical, Blocking or High bug does not ship, and one found after
release gets a fix release.

| Severity     | What it means                                                                                                     | Blocks a release |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Critical** | A command writes outside its contract, a broken tarball is published, or a security fix is never offered to users | Yes              |
| **Blocking** | A command refuses or crashes on a valid project                                                                   | Yes              |
| **High**     | False data is recorded in the lock file or the pack ledger, or an upstream change is silently missed              | Yes              |
| **Other**    | Anything else: wrong or unclear output, a missing feature, a cosmetic defect                                      | No               |

A command's contract is what this document, `--help` and the rules under
`.claude/rules/` say it writes. For adopt mode and the update commands that
is `.groundwork/` only;
`--check-update` and `--list-packs` write nothing.

### Canary before approving `release`

The `publish` job waits for a reviewer at the `release` environment. Before
approving it, run the canary on the exact tarball the `pack` job built:

1. Download the tarball the run will publish:
   `gh run download <run-id> --repo monte3l/m3l-groundwork --name release-assets --dir <scratch>`.
   It holds `monte3l-groundwork-<version>.tgz` and its SBOM.
2. Clone the canary project, `monte3l/.github`, into a scratch folder. It is
   an adopted project with packs recorded, so it exercises the update and
   ledger paths.
3. Run the candidate against the clone with
   `npx --yes --package <scratch>/monte3l-groundwork-<version>.tgz m3l-groundwork <clone> <flags>`
   for each of these:
   - `--check-update --fetch-base --json` (exit 0 or 3 is a pass)
   - `--update --fetch-base`
   - `--list-packs <clone> --json`
   - `--register-pack <name>` for one pack `--list-packs` reports as present
4. Run the same commands with the version on npm today and compare the
   outputs. Every difference must be explained by a change in this release.
5. Check the clone with `git status --porcelain`: nothing changed outside the
   contract above.

Approve the environment only when every command exits as expected, the
differences are explained and nothing was written outside the contract. Any
Critical, Blocking or High finding means rejecting the deployment, fixing it
and releasing again.

> [!CAUTION]
> Approving `release` stages the tarball on npm and publishes the GitHub
> Release. npm never lets a version number be reused, so a bad tarball can
> only be fixed by a new version.

### Escape review

A bug found after its release went out gets an escape review, whatever its
severity, recorded on its tracker item:

| Question            | What to record                                                                    |
| ------------------- | --------------------------------------------------------------------------------- |
| Severity            | The rubric level, and whether it should have blocked the release                  |
| Introduced in       | The release, and the change, that introduced it                                   |
| Why it escaped      | Which gate (unit, property, e2e, canary) should have caught it and why it did not |
| What now catches it | The test, property or canary step added, linked from the fix                      |

The fix pull request lands the new check with the fix, so the same class of
bug fails a gate next time.

## Project docs

- [`GOVERNANCE.md`](GOVERNANCE.md) -- how decisions are made and who holds
  which role.
- [`ROADMAP.md`](ROADMAP.md) -- what's planned, and what's explicitly out
  of scope.
- [`docs/architecture.md`](docs/architecture.md) -- a high-level map of how
  the two phases fit together.
- [`docs/assurance-case.md`](docs/assurance-case.md) -- the threat model
  and security design argument.
- [`docs/glossary.md`](docs/glossary.md) -- plain-English definitions of
  this repo's jargon.
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## Decision records

Decision records are kept in the owners' private Confluence space, not in this
repository. The owners edit them there directly, without a PR, and the page
history records each change. A PR that a decision shapes says so in its
description. The docs name a record by number, such as ADR 0002.

## Reporting a security issue

Don't open a public issue -- see [`SECURITY.md`](SECURITY.md).
