---
paths:
  - ".github/workflows/release.yml"
  - "release-please-config.json"
  - ".release-please-manifest.json"
  - "packages/plugin/.claude-plugin/**"
  - "packages/*/package.json"
  - "bin/npm-stage-publish.mjs"
  - "bin/check-plugin-version.mjs"
  - "bin/lib/npm-publish-args.mjs"
  - "bin/lib/plugin-version.mjs"
---

# Release rules (`release.yml`, release-please, the two `package.json`s)

> This file is the terse checklist that auto-loads when you touch the
> release pipeline, release-please's config, or either package's manifest. See
> `SECURITY.md`'s "Verifying releases" for the consumer-facing half of this
> story.

Only `@monte3l/groundwork` (the CLI, `packages/cli`) ships to npm.
`@monte3l/groundwork-plugin` (`/customize`, `packages/plugin`) is `private`
and never published there -- it distributes only through the central
`monte3l/m3l-plugins` marketplace (marketplace name `monte3l`, install id
`groundwork@monte3l`). That catalog lists it as a `git-subdir`
source (this repo, path `packages/plugin`) **pinned to a release tag**
(`@monte3l/groundwork@X.Y.Z`) and its commit. This repo ships no
`marketplace.json` of its own, and a plugin repo must not.

**The flow.** Releases follow the organisation's shared baseline
(`monte3l/.github`, `blueprint/README.md`, "Releases"). There is no changeset
to write: **the Conventional Commit type is the release.** `feat` is a minor,
`fix` a patch, `!` or a `BREAKING CHANGE:` footer a major, and `docs`, `test`,
`chore`, `ci` and `refactor` release nothing, so a user-visible change
committed as `chore` never ships. A push to `main` runs `release.yml`:

1. `prepare` (the shared `release-prepare.yml`) runs release-please with an App
   token. It opens or updates one `chore(main): release @monte3l/groundwork X.Y.Z`
   pull request (version bump, `packages/cli/CHANGELOG.md`, `plugin.json`), or,
   when that pull request has merged, tags the commit and creates a **draft**
   GitHub Release.
2. `pack` checks out the released commit (`outputs_json`'s `sha`), never
   `github.sha`: the run may be later than the release, or a delayed run may pick up a release that merged after its own push. It first proves the commit is in the history of `main`'s live tip, which it fetches itself: actions/checkout rewinds `refs/remotes/origin/main` to the run's commit when `main` has moved on (M3L-376). It runs `pnpm audit`, the
   full `pnpm verify` and `pnpm test:e2e`, packs the tarball once and makes its SBOM. It holds `contents: read` and nothing else.
   Then `replay` (the real-world replay against the release on npm) and `soak`
   (`soak.yml` on three platforms) run on that exact tarball, also with
   `contents: read`; `publish` needs both to succeed. `soak` runs third-party
   install scripts in the same run, so `pack` records the tarball's and SBOM's
   SHA-256 as job outputs.
3. `publish`, the only job holding `id-token: write`, checks out the same commit
   (so it installs the release tools `pack` audited), checks the downloaded tarball and SBOM against those digests, then checks the draft's tag
   points at the built commit, attests the tarball (provenance, whose Sigstore
   bundle is attached as `<tarball>.sigstore.json`) and its SBOM, attaches the
   three files to the draft, reads them back, and last stages the package on
   npm with `bin/npm-stage-publish.mjs`. It sits behind the `release`
   environment.
4. `finalize` (the shared `release-publish.yml`, which needs only
   `contents: write` because step 3 already attested) gets the same commit as
   `built-sha`, refuses any other, publishes the draft with an App token, then dispatches
   `release-published` to `m3l-plugins`, which opens the pin-bump pull request.

release-please counts a commit when it changes a file that ships: the CLI, the
templates or the plugin. `release-please-config.json` lists the directories that
do not ship under `exclude-paths`, so a `fix` that touches only `docs/` or
`.github/` releases nothing. It cannot exclude a root file, so a `fix` that
changes only a root file does release. Use `docs`, `ci` or `chore` for those. A
new top-level directory that does not ship belongs in `exclude-paths`.

**A plugin-only change is not live on merge.** Because the central catalog
pins a release tag and commit, a change under `packages/plugin` reaches
marketplace users only after (1) a release, which tags
`@monte3l/groundwork@X.Y.Z` (a `fix(plugin):` or `feat(plugin):` commit
causes one, since the plugin ships with the CLI), and (2) the pin-bump pull
request that `m3l-plugins` opens when the release is published. Review and
merge it there.

**Packs have no release of their own.** `templates/packs/<name>/` ships
inside the CLI tarball, so a user-visible change to one pack is a CLI change
and is a `feat` or `fix` commit like any other: `fix` for a change to an existing
pack, `feat` for a new pack, because pack names are public API (the README's
versioning policy, item 4) and a new one is new functionality. Use the pack name
as the commit scope (`fix(worktrees): ...`) so the changelog can be read per
pack. It is a naming convention only: no `version` field in `pack.json`, and no
per-pack `CHANGELOG.md`.

**Release QA.** The severity rubric (only Critical, Blocking and High block a
release), the canary on the packed tarball that runs before anyone approves
the `release` environment, and the escape review for a bug found after
release are in `CONTRIBUTING.md`'s "Release QA".

**Things that look wrong but are deliberate.**

- **Staged, not direct.** `@monte3l/groundwork`'s trusted publisher only allows
  a staged publish, not `npm publish` -- npmjs.com's own recommended,
  stronger setting, and its default for any trusted publisher created after
  2026-09-03 (this one was). A maintainer must separately run
  `npm stage approve <id>` (needs a live 2FA code: `--otp` or a prompt on the CLI, or
  npmjs.com -- **not automatable**, since no stored code stands in for it) before a version is actually
  installable. `npm stage list --package @monte3l/groundwork` finds the id;
  the staging step records the stage id in `STAGED_IDS_FILE` and a later
  "Show the staged ids to approve" step prints it and annotates the run; it also
  goes in the job summary. The
  workflow never approves anything. Why "allow npm publish" was rejected is
  in `.claude/rules/release-history.md`. The cost: `finalize` publishes the
  GitHub Release right after the staging, so it can exist for a few minutes
  to however long approval takes before `npm install` resolves the version.
- **`bin/npm-stage-publish.mjs` stages through `libnpmpublish`, not the npm
  CLI.** The npm CLI's own bundled dependencies (undici, ip-address,
  brace-expansion, ...) carried advisories that no override can reach and no npm
  release fixed (`docs/security-review.md`); `libnpmpublish` is npm's own publish
  library as an ordinary, auditable dependency. The script does the GitHub OIDC
  to npm token exchange itself (ported from npm's `lib/utils/oidc.js`, so
  re-check it when npm changes trusted publishing) and, unlike the CLI, fails
  loudly instead of falling back to no auth. A **direct** `npm publish` is not
  allowed by the staged-only trusted publisher (see above). The workflow calls
  it with the one tarball `pack` built; `bin/lib/npm-publish-args.mjs` parses
  its arguments and refuses any flag it does not know. It was reached through a
  `pnpm publish` shim while Changesets owned the publish; the shim is gone.
  The workflow also passes a required `--expect <name>@<version>` (from
  `needs.prepare.outputs.version`), and the script fails before it asks for a
  token unless the tarball's own manifest says the same, so `publish` never
  stages bytes `prepare` did not release. A prerelease version is refused when
  the effective tag is `latest` (an omitted `--tag` counts as `latest`), a
  repeated flag is refused, and the tar reader refuses a duplicate
  `package/package.json`, PAX and GNU long-name headers, a non-octal size and a
  bad header checksum, so it cannot read a different manifest than npm extracts.
- **Recovery after staging started.** Use "Re-run failed jobs", not "Re-run all
  jobs", once the draft Release holds assets: a full re-run re-packs, and if the
  bytes differ `gh release upload --clobber` puts the new tarball on the draft
  while npm holds the first one, and staging then fails as a duplicate.
  `publish` also waits on its environment reviewer inside the workflow-level
  concurrency group, so every later push to `main` queues behind it.
- **The tarball is packed once, in `pack`, and every later job takes that file.**
  `pack` and `publish` are separate jobs so the OIDC token is never present where
  build or test code runs. `publish` installs only `tools/release` with
  `--ignore-scripts`, pinning exact `libnpmpublish` and `npm-registry-fetch`
  versions in `tools/release/package-lock.json`, not a range or `latest` --
  OpenSSF Scorecard's Pinned-Dependencies check flags a floating install the
  same way it flags an unpinned Action, and this job holds the OIDC token. The
  SBOM is made in `pack` for the same reason: `pnpm sbom` needs the root install.
  Both release-tools lockfiles (this repository's and the `publishing` pack's)
  are audit-clean; `docs/security-review.md`'s "Advisories in the pinned npm"
  section keeps the history of why the npm CLI was dropped.
- **No package-manager cache in `release.yml`**, and no `cancel-in-progress`: a
  restored cache is an input an attacker can poison in the jobs that publish,
  and a half-published release is worse than a queued one.

**Versions that must agree.** `packages/plugin/.claude-plugin/plugin.json`'s
version tracks `packages/cli/package.json`'s. release-please writes both from
`extra-files` in `release-please-config.json`, in the release pull request, and
`.release-please-manifest.json` holds the version it last released. Never edit
any of the three by hand. `check-plugin-version` (the `lint`-group gate,
`bin/check-plugin-version.mjs`) fails on drift between the two files, and
separately asserts `packages/plugin/package.json` stays `private` -- a
structural guard against this design quietly regrowing the npm-publish shape it
deliberately dropped.

**Each release's template history is recorded by the `record-history` job.**
`packages/cli/data/template-history.json` holds the hashes of every released
version's templates, and the `template-history` gate fails when a released
version in `CHANGELOG.md` is missing from it, except the version in
`packages/cli/package.json`. After `finalize`, `release.yml`'s `record-history`
job runs `node bin/build-template-history.mjs` and opens a `chore: record X
template history` pull request through the contents API with the release App's
token (so the commit is GitHub-signed and its checks run). It holds
`contents: read` only, mints the token after the generator has run, and skips
when nothing changed or the branch already has a pull request. Merge that pull
request before the next release PR, which fails `verify` until then. If the job
failed, run the generator by hand after fetching the tags and land the same
commit. Never edit the file by hand.

**The `release` environment gates every job that holds the App keys, the staged
publish included.** `release.yml`'s `publish` and `record-history` jobs have
`environment: release`, and so do the jobs of the shared release workflows that
make the App token (`Prepare`, and the `publish` and `notify` jobs of `finalize`). It is a GitHub
environment (created once, by hand, via `gh api` -- not committed as JSON, same
reasoning as the branch ruleset) with two required reviewers (the maintainer and
a second org owner, see `GOVERNANCE.md`; `prevent_self_review` is on) and
deployments restricted to `main`, and it holds `RELEASE_APP_CLIENT_ID` and
`RELEASE_APP_PRIVATE_KEY` as environment secrets. It replaced the `npm-publish`
environment on 2026-12-02. For `publish` nothing changed: the job pauses before
anything is attested, attached or staged, which is the second, independent
approval this design accepts on top of npm's own staged-publish gate. What is new
is that `Prepare` waits for an approver too, so every push to `main` waits before
it opens or updates the release pull request. `release-queue.yml` cancels the older
runs still waiting there, so only the newest needs an approval. It is the org
template, a file of its own because a job in `release.yml` would wait in the same
queue, and it never cancels a run past `Prepare`. The draft release and its tag
already exist when `publish` pauses, but a draft is visible to writers only. Read
the live state with `gh api repos/monte3l/m3l-groundwork/environments/release`.

**A red "Check that the release tag points at the commit that was built" step
means the tag and the build disagree, and nothing was attested or staged.**
release-please creates the draft's tag at the commit the release pull request
merged as. The `publish` job compares it with the commit `pack` built
before it attests anything (the 1.0.3 incident behind the check is in
`release-history.md`). Moving a tag is a maintainer action, because the `tags`
ruleset blocks updating and deleting a tag with no bypass: set that ruleset's
`enforcement` to `disabled`, point the tag at the built commit
(`gh api -X PATCH repos/monte3l/m3l-groundwork/git/refs/tags/<tag>
-f sha=<built commit> -F force=true`), and set it back to `active`.

Split-out detail: `.claude/rules/release-supply-chain.md` (Scorecard signals, SBOM, audit, OpenVEX) and `.claude/rules/release-history.md` (GA record, one-time setup, superseding versions, immutable releases, which are on, and the recovery for a run that fails before the staged publish, which cannot be re-run with the fix and toggles the `tags` ruleset).
