---
paths:
  - ".github/**"
  - "lefthook.yml"
  - "bin/verify.mjs"
  - "bin/lib/verify-steps.mjs"
  - "bin/check-node-version.mjs"
---

# CI rules (`.github/**`, `lefthook.yml`, the verify runner)

> This file is the terse checklist that auto-loads when you edit this
> repo's own CI workflows or the local scripts that mirror them. See
> CLAUDE.md's "Commands" for what each `pnpm verify` group runs.

- **Continuous integration (`.github/`).** `ci.yml` has five lane jobs
  (`format`/`lint`/`typecheck`/`build`/`test`), each `node bin/verify.mjs
--group <name>`, plus an `e2e` job (`pnpm build` then `pnpm test:e2e`), an
  `e2e-macos` job (the identical invocation on `macos-latest` -- a separate
  job, never an `os` matrix, on the same `.node-version` pin), a
  `node-current` job (a full `pnpm verify` + `pnpm test:e2e` on the newest
  stable Node.js release, `node-version: ">=26"`, never `current`, which can
  resolve to a pre-release, so drift surfaces before that line becomes the next LTS --
  a separate job, never a matrix, for the same `gate-lane-parity` reason as
  below), a `node-previous-lts` job (the same on `lts/-1`, the previous LTS, so the
  published `engines` floor `>=22.13` stays tested), a `node-lts-2` job (the same
  on `lts/-2`, Node 22, until it ends on 2027-04-30: then delete the job, drop it
  from `needs` and raise the floor), and a `verify` aggregator (which `needs` all of them) -- the check the `main` ruleset gates on
  (see CLAUDE.md's "Git Workflow"). The aggregator demands an explicit
  `success` from every lane, since testing only for `failure` reports green
  over a cancelled or skipped one.
- **`dco` is a lane `verify` waits on, and it never skips.** It checks that
  every non-merge commit a PR adds carries `Signed-off-by: Name <email>` with
  the author's or committer's own email (OSPS-LE-01.01 asks for a status check).
  It runs for a documentation-only PR too, and on a push to `main` it passes
  without checking, because `verify` needs an explicit `success` from every
  lane. `dependabot[bot]` is exempt, but
  only when the PR was opened by that bot (`pull_request.user.login`, which a
  commit author field cannot forge) and the commit's author is the same bot.
  Dependabot signs off as support@github.com, which is not its author
  email. The release PR needs no exemption: release-please signs its commits
  off as `monte3l-release[bot]` (`signoff` in `release-please-config.json`). Keep `--no-divider` on the
  `git interpret-trailers` call: a Dependabot body holds a `---` line that the
  default reads as the end of the message. Pass the range through `env:`, as
  the step does, never inline in the script.
- **The `main` ruleset merges through a merge queue**, so every workflow
  behind a required check listens to `merge_group`. `ci.yml` runs in full
  there (`dco` passes as on a push, and `bin/ci-docs-only.mjs` reads a
  non-PR event as "run everything"); `Commit lint`, `Dependency Review` and
  `Gitleaks` pass at once, because the queue takes a pull request only after
  they passed on it. `dependabot-automerge.yml` is the org template
  (monte3l/.github `workflow-templates/`), pinned to the shared
  `dependabot-merge.yml`: it approves and queues a patch or minor Dependabot
  PR and labels a major for a person. Keep it as the template has it.
- **A documentation-only pull request skips the work of `e2e`, `e2e-macos`,
  `node-current`, `node-previous-lts` and `node-lts-2`, and nothing else.** Docs-only means every changed path
  is under `docs/` or is a root-level `*.md`. Each of the three jobs runs
  `bin/ci-docs-only.mjs` as a `scope` step straight after checkout, with
  `continue-on-error: true`, and gates everything after it (pnpm and Node
  setup, install, build, test) on `steps.scope.outputs.docs_only != 'true'`.
  **Skip inside the job, never with a job-level `if:` or a `paths:`
  filter**: a skipped job is not `success`, so `verify` would go red, and a
  path-filtered required check never reports. **Skip the setup too, not just
  the work**: `actions/setup-node`'s post step (still used by the two
  Node-line lanes) saves a pnpm cache, and with nothing installed that save
  throws on a cache miss and fails the job. The
  decision (`bin/lib/ci-scope.mjs`) fails toward running everything: not a
  pull request, no valid base commit, a git error, an empty diff or the step
  itself failing (empty output is not `'true'`) all mean everything runs, so
  a push to `main` always runs in full. It logs why to stderr. It diffs with `--no-renames` so moving code into `docs/` cannot hide
  the deletion. Pass event values through `env:`, never inline in `run:`.
  Widening what counts as docs-only is a decision about what proves the
  emitted baseline, so it needs the same care as a new gate.
- **`labeler.yml` labels PRs by area** (`.github/labeler.yml`, one label per
  shipped artifact) with GitHub's own `actions/labeler`, on `pull_request`,
  never `pull_request_target`. It is not a required check, and it skips
  Dependabot (keyed on `pull_request.user.login`, not `github.actor`), whose
  token is read-only. `area:ci`, `area:docs`, `area:design` and
  `area:harness` are shared labels from the org blueprint
  (`monte3l/.github`, `blueprint/labels.json`); a repo-specific label is
  created by hand with `gh label create <name> --color 554d50 --description ...`,
  because one the action creates itself comes out in GitHub's default grey.
  `pull-requests: write` is enough to apply them. There is
  `.github/CODEOWNERS`, which names both org owners and is enforced:
  `require_code_owner_review` is on, so keep the file valid and never remove
  an owner without a replacement.
- **Two rules keep `gate-lane-parity` (the toolchain grader) working against
  this repo: never name a step id in a workflow** (name a group), **and
  never matrix the lanes** -- `--group ${{ matrix.group }}` reads as
  dynamic, and because the grader concatenates every workflow file into one
  surface, that one line switches the check off for all of them. `pnpm eval`
  never runs in CI (paid model calls). **CodeQL is GitHub-managed default
  setup and has no file in this repo -- do not add a `codeql.yml`**, it
  collides with default setup.
- **`pnpm/setup` is allowed in the `ci.yml` pinned-toolchain lanes and
  `security-audit.yml` only (#319)**, with `node-version-file: .node-version`,
  `install: false` and no `cache`, pinned to a commit SHA. Never in
  `release.yml` (it restores a lockfile-verification cache whatever `cache`
  says, and those jobs hold the OIDC token), `soak.yml` or `templates/core`.
- `bin/check-node-version.mjs` is live here now: every lane that runs the
  pinned toolchain takes Node from `node-version-file: .node-version`, and a
  `runtime: node@N` literal fails it too;
  `node-current`, `node-previous-lts` and `node-lts-2` are the deliberate, documented exceptions,
  and the gate's own regex (which only rejects a hardcoded **digit**) allows them. `release.yml` follows the same two rules and adds a third: **it never
  writes the text `verify.mjs`**. The grader reads a workflow as text, so a
  bare or dynamic invocation there switches `gate-lane-parity` off for
  `ci.yml` too -- measured, not assumed: the structural check count drops 48
  to 43 and no finding is raised. Its `pack` job runs `pnpm verify` instead,
  which the scraper cannot see and which is a full run of every group
  anyway.
- Every action in every workflow (including `scorecard.yml`) is pinned by
  commit SHA with a `# vX.Y.Z` comment naming the tag pinned to --
  Dependabot (`.github/dependabot.yml`) opens a PR to move the pin forward,
  the same as it would for a floating tag, so this costs nothing in
  maintenance and closes the "a compromised upstream tag" class of
  supply-chain risk a floating `@v7` doesn't. `scorecard.yml` runs
  `ossf/scorecard-action` weekly (plus on push to `main` and
  `workflow_dispatch`) and publishes results for the README badge; it is
  never writes repo contents (only the SARIF upload and OIDC) and is not a
  required check. `supply-chain.yml` runs OSV-Scanner through Google's
  reusable workflows (pinned by SHA like every action): on a pull request it
  fails only on a vulnerability the PR introduces, and on push, weekly and on
  demand it scans every lockfile in the tree (the npm lockfiles under `tools/`
  too, which the daily `pnpm audit` never reads) and checks each package's
  license against the allowed list. OSV.dev includes the OpenSSF
  malicious-packages reports, so a known-malicious package fails the same
  scan. `osv-scanner.toml` holds the exemptions, each with a `reason` and an
  `effectiveUntil`; the full scan passes `--config` explicitly because the file
  is auto-loaded only for lockfiles in its own directory, and the PR scan does
  not pass it, because the base-branch scan would fail in the PR that first
  adds the file. Keep `--licenses` in step with `allow-licenses` in
  `dependency-review.yml`, and `osv-scanner.toml`'s license exemptions in step
  with `.github/dependency-review-config.yml`. It is not a required check until
  it has a clean run on `main`. Scorecard scores the **repo's** practices; the
  README's badge for the supply-chain workflow replaces a per-package score
  badge, because no free badge gives one. Bundlephobia was considered and
  rejected: it measures browser-bundle size, which doesn't apply to a bin-only
  CLI with no importable entry point (see `packages/cli/package.json`'s
  `exports`). Snyk overlaps with OSV-Scanner and `dependency-review.yml` for a
  package that has zero runtime dependencies to begin with. `reuse.yml` runs `reuse lint`
  against `REUSE.toml` (the `license-headers` verify step checks only the
  header extensions, never that REUSE itself is satisfied), and
  `workflow-lint.yml` runs actionlint and zizmor on any change to a workflow;
  both are copied from the org's `workflow-templates/` and neither is a
  required check. `gitleaks.yml` runs
  `gitleaks/gitleaks-action` (secret scanning) on the same
  push/PR/weekly/dispatch shape as `scorecard.yml`, and is a required check on
  `main`'s ruleset (alongside `verify`, `Dependency Review` and `CodeQL`). Its
  `GITLEAKS_VERSION` is pinned above the action's own stale built-in
  default and Dependabot doesn't track it, so bump it by hand periodically;
  `GITLEAKS_LICENSE` (a free org license, required because this repo is
  org-owned) is an org-level secret set up outside this repo.
  `.gitleaks.toml` allowlists `generic-api-key` for
  `packages/cli/data/template-history.json` alone: it maps template paths to
  sha256 digests, and a path containing a word like `api` or `secret` next to
  a digest reads as a key. Do not widen it, and expect any new generated file
  that pairs names with digests to need the same scoped entry.
- `security-audit.yml` runs `pnpm audit --audit-level=high` daily (and on
  dispatch) and opens one `security`-labelled issue if it fails. Root
  Dependabot has npm updates off on purpose and Dependency Review only sees
  what a PR changes, so this is the only thing that notices an advisory
  published against an already-locked dependency. It mirrors the workflow
  `templates/core` emits, except that the root copy sets up pnpm and Node with
  `pnpm/setup` (see `docs/known-gaps.md`) and the emitted one keeps
  `pnpm/action-setup`.
  `release.yml`'s `pack` job runs the same audit before any release, so the daily
  run and the release gate agree; the policy behind both is `SECURITY.md`'s
  "Dependency and code-scanning findings".
- `docs.yml` ends with a `smoke` job (`needs: deploy`) that runs
  `node design/source/docs-kit/check-live.mjs --site _site` against the `docs-site`
  artifact the `build` job produced: every page, the 404 page and every asset
  on the live site must equal the built file, with every `_headers` header at
  its exact value, retried for about a minute after a deploy.
  `docs-live.yml` runs the same check daily against a fresh build of `main`
  and adds `--metadata` (package.json against the GitHub repo's description,
  homepage and topics). It never deploys. The check ships in the vendored docs kit and is tested in m3l-design.
  A 403 from either run means Bot Fight Mode or another Cloudflare
  bot-protection setting was turned back on (`docs/cloudflare-docs.md`).
- `soak.yml` is manual only (`workflow_dispatch`, input `version`, a dist-tag
  or exact version, default `latest` here and in `bin/soak.sh`) and not a required check. It runs `bin/soak.sh` against
  the **published** `@monte3l/groundwork` from the registry, never the
  checkout, on `ubuntu-24.04`, `ubuntu-24.04-arm` and `macos-latest`: the
  only place the registry artifact, and Linux arm64, are exercised
  (`ci.yml`'s `e2e-macos` already covers macOS arm64, from the checkout). An `os` matrix
  is fine here, unlike the verify lanes, because the file runs no verify
  group and so never reaches `gate-lane-parity`; keep it that way (no
  `verify.mjs`, `--group` or `--step` anywhere in it, comments included).
  Each matrix leg uploads `results.tsv` and `logs/` from `$RUNNER_TEMP/soak` as
  the artifact `soak-<os>`, kept 14 days (`if-no-files-found: warn`).
- **There is deliberately no automated PR review workflow.** The root
  `claude-pr-review.yml` (Anthropic's documented "Run a skill" review, the
  `code-review@claude-code-plugins` plugin posting as `claude[bot]`) was
  removed on 2026-10-03, to stay out until Anthropic fixes the bug it kept
  hitting: a green run that posts nothing is claude-code-action#1646 (this
  exact plugin and action pairing), #1499, #1852, #1523, #1679 and #1823, all
  open with no Anthropic reply and no official workaround as of 2026-10-02.
  The plugin backgrounds its sub-reviewers and the action ends the session at
  the first `result`. The last version carried three mitigations that only
  reduced it (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, `Bash(gh pr
comment:*)` in `--allowedTools`, and a `Verify Claude posted` step failing
  the job when `claude[bot]` had posted nothing) and it posted as the Claude
  GitHub App, never approving or blocking, so no ruleset check ever depended
  on it. To restore it, take the file from git history (`git log --diff-filter=D
-- .github/workflows/claude-pr-review.yml`), re-check those issues first,
  and re-add the references this change removed from `CLAUDE.md`,
  `CONTRIBUTING.md` and `docs/assurance-case.md`. The `claude-github` pack still
  ships its own `claude-pr-review.yml` twin to bootstrapped projects; that is
  deliberately unchanged here.
- **There is no `claude.yml`.** The `@claude`-mention workflow (Anthropic's
  `anthropics/claude-code-action`) was retired on 2026-10-16. It was added on
  2026-09-25 and ran 132 times, every run skipped by its `if:` gate; its
  `CLAUDE_CODE_OAUTH_TOKEN` was never set at any scope, and its job held
  `contents`, `pull-requests`, `issues` and `id-token` writes for nothing. To
  restore it, take the file from git history (`git log --diff-filter=D --
.github/workflows/claude.yml`) and redo its one-time setup: install the
  [Claude GitHub App](https://github.com/apps/claude), run `claude setup-token`,
  and `gh secret set CLAUDE_CODE_OAUTH_TOKEN --org monte3l --repos m3l-groundwork`.
  The `claude-github` pack still ships its own `claude.yml` and `claude-pr-review.yml`
  to bootstrapped projects, deliberately unchanged here.

## Design record

> Moved verbatim from the root `CLAUDE.md` ("Architecture notes") so it loads only when you edit the files it governs.

- **`bin/lib/verify-steps.mjs` is the single source of truth `pnpm verify`,
  every `lefthook.yml` `pre-push` lane, and every CI job reads from --
  keyed by _group_ (`format`/`lint`/`typecheck`/`build`/`test`), not by
  individual step id.** Both YAML files name a group, never a step, which
  is what lets a pack register a gate (appended to the
  emitted project's `bin/lib/verify-steps.packs.json`, a plain JSON array,
  source `templates/core/bin/lib/verify-steps.packs.json`) without either
  YAML file changing. The emitted baseline does the same
  (`templates/core/bin/lib/verify-steps.mjs` adds `CORE_STEPS` plus pack steps). Add a new
  gate to `VERIFY_STEPS` here (or `CORE_STEPS` in the baseline), not as a
  bespoke script invocation in either YAML file. (The `e2e` lane calls
  `pnpm test:e2e` directly; `gate-lane-parity` only checks verify groups.)
