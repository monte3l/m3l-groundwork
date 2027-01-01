---
reviewed: 2026-11-20
---

# Roadmap

What this project intends to do, and not do, over roughly the next year.
Work that can be closed is an item in the maintainers' private Jira tracker,
and its entry here names only the key, such as `tracker: M3L-47`. What stays true
until something changes is written here, so it survives outside any one tool --
see `documentation_roadmap` in the
[OpenSSF Best Practices badge](https://www.bestpractices.dev/) criteria. The
rule for which goes where is the org's
[tracking policy](https://github.com/monte3l/.github/blob/main/blueprint/tracking.md).
This file lists what is still ahead; what has shipped is in the git history
and the GitHub Releases.

## Now: the 1.x series

The public API has been frozen since the first `1.0.0-rc`
(see the README's ["Versioning policy"](README.md#versioning-policy)), and
`1.0.0` shipped it unchanged. The project follows SemVer from there: `fix`
commits ship as patch releases and backwards-compatible `feat` commits as
minor releases (the [GitHub Releases](https://github.com/monte3l/m3l-groundwork/releases) list the latest), while a breaking change to the
public API waits for a major release. Which commit type releases what is in
[`.claude/rules/releases.md`](.claude/rules/releases.md), which
[`CLAUDE.md`](CLAUDE.md#releases) summarises.

Adding a pack to an existing project has shipped
([#377](https://github.com/monte3l/m3l-groundwork/issues/377)):
`m3l-groundwork <dir> --add-pack <name>` stages the pack under
`.groundwork/add-pack/<name>/` and installs nothing, and
`/groundwork:customize add-pack <name>` confirms and installs it, then records it in
`.groundwork/installed-packs.json`. It extends adopt mode's survey-only
contract rather than loosening it. Updating an existing project has shipped
too: `--check-update` reports what changed, `--update` stages a three-way plan
under `.groundwork/update/`, and `/groundwork:customize update` applies it (see the
README's ["Updating a project"](README.md#updating-a-project) and
ADR 0002).

Keeping `templates/core` and `templates/packs/` current against upstream
TypeScript and Anthropic guidance is ongoing, ordinary maintenance, not a
one-time milestone -- see `docs/research/*.md` and the `typescript-guidance`
/ `harness-guidance` skills.

## Next 12 months

- **2.0.0, the plugin release.** It has four breaks:
  - `/customize` becomes `/groundwork:customize`, shipped in the groundwork Claude Code plugin.
  - The baseline's guard hooks are no longer copied into projects, because the plugin runs them. An upgrade removes only unedited copies recorded in `.groundwork/groundwork.lock.json`, and only once the owner confirms the plugin with `--plugin-installed`. (tracker: M3L-387)
  - The guards gain `guard-readonly-bash`, which keeps the read-only review agents' `Bash` to read commands, and the `inject-decision-gate` prompt hook moves to the `harness-extras` pack. `--update` stages the removal of the baseline's unchanged copy of the decision gate. (tracker: M3L-384)
  - The Node 22 floor stays until Node 22's end of life on 30 April 2027.

  1.10.0 and 1.11.0, the last 1.x minors, warn about each break during install and upgrade, and 2.0.0 ships at least two weeks after the release that first prints each warning. See the README's ["Upgrading to 2.0.0"](README.md#upgrading-to-200). (tracker: M3L-374)

- **`pnpm/setup` for the rest of CI.** The main lanes, the daily audit and
  mutation testing have moved. The publish jobs, the replay, the soak, the
  Node-line lanes and the emitted baseline stay on `pnpm/action-setup` until
  the upstream cache and PATH bugs (pnpm/setup#29, #66, #67, #102, all open on
  2026-12-13) are fixed -- see
  [`docs/known-gaps.md`](docs/known-gaps.md). (tracker: M3L-47)
- **Automated PR review, only if it can be made reliable.** This repository
  has none: the `claude-code-action` workflow was removed because it could
  finish green without posting anything (see
  [`.claude/rules/ci.md`](.claude/rules/ci.md)). The candidate replacement is
  a manually dispatched workflow that runs the Claude Code CLI's
  `/code-review` directly, not through that action. It is unproven. It goes
  ahead only if it posts reliably, its per-review cost is acceptable, and it
  fails the job when nothing was posted. It will never be a required check.
  The `claude-github` pack's own review workflow is a separate implementation and
  is not affected. (tracker: M3L-48)

## Known limits

The detail behind each of these, and the other accepted gaps, is in
[`docs/known-gaps.md`](docs/known-gaps.md).

- **Growing the bus factor past 1 needs the second owner, not code.** See
  [`GOVERNANCE.md`](GOVERNANCE.md#bus-factor). The `main` ruleset requires one
  approval from someone other than the author, so the second org owner already
  approves the maintainer's pull requests (the auto-merge App approves patch and
  minor Dependabot updates), and `two_person_review` closes on its own as
  reviewed changes outnumber older ones. `bus_factor` needs the second owner to
  take on release and security-response duties (and npm access, which no one
  else holds). The organization stays at two members, so
  `contributors_unassociated` is an accepted limit. No committed timeline. See
  [`GOVERNANCE.md`](GOVERNANCE.md#gold-level-criteria-this-project-does-not-meet).
  (tracker: M3L-288)
- **Adopt mode's post-merge cap counts are an estimate.** They assume no name
  overlap between the baseline's agents, skills and hooks and the project's
  own. That is enough to flag "you may go over budget", and `/customize`'s Step 0
  confirmation settles it. (tracker: M3L-73)
- **Only a schema 1-4 adopt inventory still reads additions from an absolute
  `templateRoot`.** From schema 5 they are staged and hash-checked, and Step 0
  reports a vanished path and asks for a re-run. (tracker: M3L-74)
- **Worktree-only editing is enforced by `guard-shared-checkout.mjs`, not by
  the `worktrees` pack.** The hook blocks any edit, `git commit` or new branch in
  the main checkout, so work happens in a worktree off `origin/main`. The rest of
  the `worktrees` pack will not be installed here. (tracker: M3L-75)
- **GitHub settings live outside the repository.** Org-write and secret-write
  actions need a human, so they were applied by hand. The commands are in
  [`docs/github-blueprint.md`](docs/github-blueprint.md). (tracker: M3L-76)
- **This repository has no automated PR review.** See the candidate above. (tracker: M3L-48)

## Unverified

No claim is unverified right now. Automated PR review is tracked under Known
limits (tracker: M3L-48).

## What this project will not do

- **Add a runtime dependency to `packages/cli`** without a very strong
  reason (see [`CLAUDE.md`](CLAUDE.md#architecture-notes)). The CLI's zero-
  dependency, offline-except-for-`pnpm install` design is a hard constraint,
  not a style preference, and every roadmap item above is expected to
  respect it.
- **Add a templating engine.** Token substitution stays a plain, auditable
  string replace (`packages/cli/src/tokens.ts`) -- see `CLAUDE.md`'s
  "Architecture notes" and `tokens.ts`'s own header comment.
- **Publish `@monte3l/groundwork-plugin` to npm.** It ships only through the
  central `monte3l/m3l-plugins` Claude Code marketplace; see the README's ["Releasing"](README.md#releasing)
  section for why.
- **Let adopt mode write project files directly.** Its contract --
  survey-only, writing nothing but `.groundwork/` -- is
  load-bearing and asserted by `adopt.e2e.test.ts`; every future adopt-mode
  feature extends that contract rather than weakening it: `--add-pack`, for
  example, stages only under `.groundwork/add-pack/` and leaves the install
  to `/groundwork:customize add-pack`.
- **Chase a generic npm-package-quality heuristic that doesn't fit a CLI**
  (a fake `types`/`exports["."]` entry, for example). `@monte3l/groundwork`
  is a CLI, not a library, and removing those fields was a considered breaking
  change (see the CLI's `CHANGELOG.md`). Adding them back to satisfy a
  heuristic written with libraries in mind would undo it.
