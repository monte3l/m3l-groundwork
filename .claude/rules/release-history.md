---
paths:
  - "release-please-config.json"
  - "bin/deprecate-superseded.mjs"
  - "bin/lib/deprecation-plan.mjs"
---

# Release history, setup and deprecation (GA record, one-time setup, superseding versions)

> Split verbatim from `.claude/rules/releases.md` so it loads only when you edit the files it governs.

**Prerelease mode is over.** The CLI shipped one `0.x` line
(`0.1.0-next.N`, on the `next` dist-tag), then `1.0.0-rc.N` on the `rc`
dist-tag, and left `rc` mode in the PR that made `1.0.0` (Changesets, which
drove releases until 1.0.5, was in `pre` mode until then). `1.0.0` is the
same code as `1.0.0-rc.8`, published on `latest` (which had pointed at the
`0.0.0` placeholder). The public API (see the README's "Versioning policy")
has been frozen since the first `rc`. Releases are now cut by release-please
from Conventional Commits, so there is no prerelease mode to enter or exit. A
prerelease would need release-please's `prerelease` options and a `--tag` for
`bin/npm-stage-publish.mjs`, which refuses a prerelease without one.

**GA promotion checklist** (kept as the record of how `1.0.0` was gated, and
the template for the next major). Every item was true when `rc` was left; each
one has a command or a file that proves it.

1. **The public API is unchanged since the first `rc`.** No `minor` or
   `feat` or breaking commit has landed (`git log` since the first
   `1.0.0-rc.N` tag), and every surface in the README's "Versioning policy"
   still matches the code.
2. **`main` is green and the last `rc` works from the registry.** The
   `verify` aggregator passes on `main`, and a manual `soak.yml` run against
   the published `rc` passes on Linux x64, Linux arm64 and macOS.
3. **The last `rc` is installable.** `npm view @monte3l/groundwork dist-tags`
   shows it on `rc`, so its `npm stage approve` (a live 2FA code, never run by
   the workflow) is done.
4. **No open high-severity finding.** There is no open `security-audit.yml`
   issue, no open high-severity Dependabot or code-scanning alert, and the
   open npm bundled-dependency advisories in `docs/security-review.md` are
   either fixed upstream or still recorded there as accepted.
5. **The plugin and the CLI agree.** `pnpm check:plugin-version` passes, so
   the plugin tag the central marketplace pins carries the stable CLI's version.
6. **The docs say what the live settings are.** `pnpm verify` passes (the
   `docs` step included), and the read-only `gh api` commands in
   `docs/github-blueprint.md` still return the values that file states.

The exit was: leaving Changesets' `pre` mode and a `patch` changeset in one PR,
the version PR, the `npm-publish` environment approval (now `release`) and `npm stage
approve`. Once `latest` pointed at `1.0.0`, a docs PR dropped `@rc` from the
README. Read the dist-tags with `npm view @monte3l/groundwork dist-tags` (on
2026-10-16, after `1.0.3`: `latest`, `next` and `rc` all `1.0.3`). On
2026-10-19, with `1.0.4` as `latest`, every version before it is deprecated.
The messages are `Superseded by <version>. Use @monte3l/groundwork@latest.`
(the `0.1.0-next.*` releases and `1.0.0-rc.2` to `1.0.0-rc.8` name `1.0.0`;
`1.0.0` names `1.0.1`; `1.0.1` and `1.0.2` name `1.0.3`; `1.0.3` names
`1.0.4`), except `0.0.0`: `Empty placeholder. Use @monte3l/groundwork@latest
(1.0.0 or later).` `latest` moved off the `0.0.0` placeholder.

**Deprecating superseded versions is one maintainer command, run after
`npm stage approve`.** `node bin/deprecate-superseded.mjs` is a dry run that
prints the plan; `--expect <version> --apply` runs it. It deprecates every
version below `latest` that is not already deprecated (prereleases included)
with exactly `Superseded by <latest>. Use <name>@latest.` (for example
`Superseded by 1.0.4. Use @monte3l/groundwork@latest.`), the wording the
versions deprecated by hand already carry. `<name>` is the packument's `name`.
It leaves existing messages alone. The message on `0.0.0`
(`Empty placeholder. Use @monte3l/groundwork@latest (1.0.0 or later).`) was a
hand-written one-off; the script never generates it. `release.yml`'s
"Show the staged ids to approve" step prints the exact command for a stable
version. Three properties are deliberate:

- **It is not a CI step.** A staged version is not installable until
  approved, so deprecating at publish time would leave only deprecated
  versions installable until then, and for good if the approval never comes.
  The trusted publisher's OIDC token is also scoped to publishing, so running
  it in CI would mean storing a long-lived npm token, which this design avoids.
- **`--apply` requires `--expect`, which checks `latest` first.** The script
  refuses `--apply` without `--expect <version>`, and refuses when `latest` is
  not that version, which is what catches running it before the approval.
- **One `npm deprecate` call per run, never one per version.** npm's
  `deprecate` takes a version range, so the script passes the planned exact
  versions as one `a || b || c` range and npm writes the packument once, which
  means one 2FA challenge. Pass `--otp <code>` to skip the browser entirely:
  npm sets `auth-type` to `legacy` whenever `otp` is given. Without it, npm's
  web authentication opens one browser approval for the whole batch. The range
  names exact versions rather than `<latest` so existing messages are not
  overwritten.

A granular "bypass 2FA" token was rejected for this: npm documents it for
publishing only and it is long-lived. The browser's "remember for 5 minutes"
option is documented for `publish` only, so nothing here relies on it.

**One-time setup, done by hand, that this design depends on.** npm cannot
configure a trusted publisher for a package that does not exist yet, so
`@monte3l/groundwork` was first published once as a `0.0.0` placeholder with a
temporary token (`@monte3l/groundwork-plugin` needs none of this -- it never
touches npm). That is also why `latest` pointed at `0.0.0` until the first
stable release. **The trusted publisher is bound to the workflow filename
`release.yml` (the bare name, not a path): renaming or moving that file
breaks publishing** until it is reconfigured on npmjs.com. The release PR is opened with a GitHub App installation token, not the default
`GITHUB_TOKEN` (see "The release PR authenticates as a GitHub App" below),
so despite an earlier version of this doc, the repo's own
**Allow GitHub Actions to create and approve pull requests** toggle
(`can_approve_pull_request_reviews`) is not actually needed for that step,
and it is off (`gh api repos/monte3l/m3l-groundwork/actions/permissions/workflow`
returns `false`). The trusted publisher's
**allowed actions is staged-only** (`npm stage publish`, no direct
`npm publish`) -- npm's own default for any trusted publisher created since
2026-09-03, and its explicit recommendation over direct publish. What that
costs is in `releases.md`'s "Staged, not direct". Checking "allow npm publish"
instead was considered and rejected. The package is a solo-maintainer CLI, not
the "high-impact, widely-used" case npm is targeting, but the release PR is
already a reviewed gate before anything reaches `publish`, and the `publish`
job's own containment (no build or test code, `--ignore-scripts`) already
limits what a compromised token could do. Staging adds a second, stronger gate
on top of a design that already had one.

**The release PR authenticates as a GitHub App, not the default
`GITHUB_TOKEN`.** `main`'s branch ruleset (see CLAUDE.md's "Git Workflow")
requires its status checks on every PR, with an empty bypass list -- including
this one. A PR opened with the default
`GITHUB_TOKEN` never triggers `pull_request`-event workflows (GitHub's own
anti-recursion rule), so those checks would never post and the PR could
never merge. The shared `release-prepare.yml` in `monte3l/.github` instead
mints a one-hour installation token from the organisation's `monte3l-release`
GitHub App (`actions/create-github-app-token@v3`, reading the
`RELEASE_APP_CLIENT_ID` / `RELEASE_APP_PRIVATE_KEY` secrets of the `release`
environment, see `releases.md`), scoped to this repository with `contents: write`,
`pull-requests: write` and `workflows: write` (GitHub refuses to create a release
without the last one when a workflow file changed after the released commit). That makes the PR behave like any human-opened one, and
GitHub signs commits made through the API as the App, so the signed-commits
rule holds with no bypass actor. release-please signs the commit off as the
App (`signoff` in `release-please-config.json`), which the `dco` lane needs.
This replaced a repository-specific `m3l-groundwork-release` App that served
the Changesets version PR.

**Why `publish` checks the release tag against the built commit.** Under
Changesets the tag was made after the staged publish, and
`@monte3l/groundwork@1.0.3`, built from `2850f8e`, waited about 3.5 hours at
the publish gate (then the `npm-publish` environment) while `main` moved, so
its tag landed on `73af011`. The tag was moved back by hand on 2026-10-19, the
only time that procedure (`releases.md`) has been used.

## Immutable releases

**Immutable releases are on.** The draft-first flow attaches every asset before
the release is published, so immutable releases (which lock the tag and assets at
publish) are compatible with it. `@monte3l/groundwork@1.1.1` was the first
release published this way, and `gh release verify` passes on it.

## Recovering from a release run that fails before the staged publish

**A release run that fails before the staged publish cannot be re-run with the
fix.** A re-run uses the workflow file of the original commit. release-please has
already tagged the release and marked its pull request `autorelease: tagged`, so a
new run creates no release and `publish` is skipped. Nothing irreversible has
happened up to the staging step: npm holds nothing, and a draft is visible to
writers only. This happened to 1.1.1 (run 39974728711, the SBOM attestation took a
glob where it needs one file). To recover:

1. Before merging the fix, delete the draft and its tag, and mark the release
   pull request pending again. The `tags` ruleset blocks deleting a tag with no
   bypass, so set its `enforcement` to `disabled` first and back to `active`
   straight after. List releases through the API to find the draft's id:
   `gh release view` cannot see a draft.
   ```sh
   gh api -X DELETE repos/monte3l/m3l-groundwork/releases/<draft id>
   gh api -X DELETE repos/monte3l/m3l-groundwork/git/refs/tags/<tag>
   gh pr edit <release pr> --remove-label "autorelease: tagged" --add-label "autorelease: pending"
   ```
2. Merge the fix. The new run recreates the draft and the tag, both on the
   **release pull request's** commit, and packs that commit. Do not move the tag:
   `publish` and `finalize` both refuse a tag on any other commit.
3. Approve the gates, then `npm stage approve`.

This works for a fix in `release.yml` or `soak.yml`, and in `bin/replay.mjs` or
`bin/soak.sh`, because those come from the run's own commit. A fix anywhere else,
such as the CLI or `bin/npm-stage-publish.mjs`, is not in the released commit, so
it needs the alternative below.

> [!WARNING]
> Check that the `tags` ruleset is `active` again afterwards, with its three rules
> (`deletion`, `non_fast_forward`, `update`) and no bypass actor. When a script
> asks whether a tag exists, test the exit status of `gh api`, not its output: a
> 404 prints its error body to stdout.

The alternative is to leave that version unpublished and ship its changes in the
next patch. That leaves a tag with no matching npm version, and the daily pin
check in `m3l-plugins` reports `m3l-groundwork-customize` stale until the next
release. The ruleset has no `creation` rule, so release-please can create a tag
while it is active.
