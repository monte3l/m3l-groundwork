# Known gaps

> Moved verbatim from the root `CLAUDE.md` ("Known gaps"): what is deliberately out of scope so far.

- `templates/packs/` ships twelve packs, each covering one theme (wiring contract
  and each pack's `adoptNotes` live in `templates/packs/README.md` and its
  `pack.json` files). `harness-extras`: Claude Code session hooks
  (compaction-handoff hooks, `inject-decision-gate`, `guard-shell-portability`). `statusline`: the
  `statusLine` renderer and the `subagent-rows` mod (a project-local plugin
  that replaces the deprecated `subagentStatusLine` key); the only pack using
  `wiring.settingsTopLevel`, and in adopt mode `/customize` (not `merge-json`)
  skips the `statusLine` key and its two scripts when the key is already set,
  installing only the mod. The status line has an opt-in m3l-design palette
  (`GROUNDWORK_STATUSLINE_THEME`, offered by `/customize`, never the default),
  and the `subagent-rows` mod reads it through the documented
  `$.settings.read({ key: "env" })`, since its hook module has no `process.env`.
  It picks the light or dark variant from Claude Code's own `theme` setting
  (`$.settings.read({ key: "theme" })`: `light*` or `dark*`). A `theme` of
  `auto` or `custom:*` says nothing about the background, so the mod falls back
  to `COLORFGBG` in the settings `env` block and then to dark; it cannot see the
  shell's `COLORFGBG`. Both reads were observed in a live session (Claude Code
  2.1.332, 2026-11-25, with a debug copy of the mod that stamped the resolved
  theme and palette into each row): a `theme` in `settings.json` and a choice
  made with `/theme` both reach the mod, and a `/theme` change shows after the
  next start. **Accepted limit:** the coloured effort and elapsed-time segments
  have not been seen in a live session, because the rows observed carried no
  effort or elapsed time to colour, and no further live check is planned. `quality`:
  `type-design-analyzer` agent and the `check-file-budget` ratchet. `claude-github`:
  `claude-action` in mention-mode and an automated PR-review workflow, which
  need an auth secret the pack cannot create. `github`: three `gh` skills.
  `publishing`: the release pipeline adapted from the Changesets one this
  repo used before release-please (see "Releases"); **fresh mode only**, since it encodes registry and GitHub
  App decisions too project-specific to automate in adopt mode, and it cannot
  wire `@changesets/cli` because a pack never edits dependencies. `supply-chain`:
  `gitleaks.yml`, `scorecard.yml` and `osv-scanner.yml`, adopt-capable for every project kind (the
  SPDX header gate is the separate fresh-only `licensing` pack, because it
  fails an established project's `pnpm verify` until a one-time backfill). `worktrees`: enforces
  worktree-only src/tests development (`guard-worktree-only.mjs`, a
  `working-in-worktrees` skill, dependency-install and `core.bare` repair
  hooks, a `.worktreeinclude`); `recommended: false` in `pack-map.ts` on
  purpose, since it changes the day-to-day workflow. `frontend`: a read-only
  `ui-reviewer` agent (a static WCAG 2.2 review, with anything needing a
  browser reported as `NOT CHECKED`) and a `new-component` skill that mirrors
  a sibling component; recommended only for the `frontend` kind. `service`: a
  read-only `performance-analyzer` agent (a static review for blocking calls
  and unbounded work, with anything needing profiling reported as
  `NOT CHECKED`) and an `api-doc` skill that writes an OpenAPI description
  from the routes the code defines; recommended only for the `service` kind.
  `devcontainer`: an optional dev container that gets Node and pnpm from a
  `mise.toml` and `mise.lock` the pack also ships; fresh mode only and
  `recommended: false`, and its Dependabot entries arrive through a setup
  step, since a pack never edits YAML.
- **CI uses `pnpm/setup` only in part.** Re-checked 2026-11-25 against
  v3.2.0 (#319): no open hang report, and the one possible network bug
  (pnpm/setup#97, `tls handshake eof`) comes from behind a corporate registry.
  The `ci.yml` lanes that read `.node-version` (format, lint, typecheck, build,
  test, `e2e`, `e2e-macos`), `security-audit.yml` and `mutation.yml` now use it, with
  `node-version-file: .node-version`, `install: false` and its store cache off
  (pnpm/setup#67 and #102: it restores almost nothing, or a stale store).
  `check-node-version.mjs` also rejects a `runtime: node@N` literal now, so
  the Node pin cannot slip in through that input. These stay on
  `pnpm/action-setup` + `actions/setup-node`, on purpose:
  - `release.yml` holds the OIDC token. `pnpm/setup` restores and saves a
    lockfile-verification cache on every run, whatever `cache` says, and the
    file forbids any restored cache; it has no `registry-url` for the
    Scorecard Packaging check either.
  - `replay.yml` stands in for `release.yml`'s `pack`, so it keeps the same
    setup. It also puts an `npm` shim first on PATH and calls the real npm
    behind it, which is where pnpm/setup#66 (PATH after the runtime install)
    bites.
  - `soak.yml` stands in for an adopter, runs `npx` (pnpm/setup#66) and runs
    on arm (pnpm/setup#29).
  - `node-current`, `node-previous-lts` and `node-lts-2` pin Node release lines
    (`>=26`, `lts/-1`, `lts/-2`) that `node-version-file` cannot express.
  - `templates/core` keeps `pnpm/action-setup`: an adopter's org may restrict
    actions as well, and the baseline should not require `pnpm/setup`.

  The org's actions allowlist needs `pnpm/setup@*` for the migrated lanes
  (`docs/github-blueprint.md`, row 5). Revisit the rest when #66, #67 and #102
  are fixed upstream.

- **`.claude/` harness support for working **in this repo** (as opposed to what
  it emits) is now installed** -- see "Agent Operating Model" above for what
  and why. It arrived by running this repo's own published CLI against
  itself (`npx @monte3l/groundwork@next .` at the time, adopt mode; an adopter now
  uses the default `latest` tag, see `.claude/rules/releases.md`) and its own
  `/customize` skill, the same path any adopter follows -- self-hosting as
  the first real end-to-end proof of both, not a hand-rolled install. Grade
  it with the same rule module `templates/core`'s `bin/check-harness.mjs`
  uses (see "Definition of Done" for the command) -- 0 structural findings
  expected. A later `/customize` pass (2026-10-20) back-ported the baseline
  fixes this copy had missed and installed two packs on top of the
  `statusline` pack it already had: `harness-extras` (the compaction-handoff
  hooks and `guard-readonly-bash`) and `github` (`reviewing-dependabot-prs`,
  `triaging-scan-alerts`, `watching-pr-checks`). It kept every toolchain and
  CI file as this repo's own, as the first pass did. The root keeps its own
  copies of the guard hooks and of `/customize`, which 2.0.0 no longer writes
  into projects: the guards must run here without the plugin, and a guard in the
  plugin stands down where a project has and registers its own copy.
  What **does** already exist independently is `.claude/worktrees/**`,
  created ad hoc whenever a subagent runs with
  `isolation: "worktree"`: a full second checkout of this repo, uncommitted
  state included. `.gitignore`, `.prettierignore`, `eslint.config.js` and both
  vitest configs exclude it explicitly -- without that, prettier fails on a
  sibling session's in-progress formatting and every test in the repo runs
  twice. Add the same exclusion to any new file-discovery config (a future
  ESLint plugin config, a coverage include list) rather than assuming the
  existing excludes cover it. `templates/core` carries the same four
  exclusions, plus `.gitignore` entries for `.env`/`.env.local`/
  `.env.*.local` (never commit secrets, regardless of whether a project adds
  its own `.worktreeinclude` file) so an emitted project gets the same
  protection from day one -- see
  `packages/cli/tests/survey/fs-walk.test.ts` and
  `packages/cli/tests/post-edit-verify.test.ts` for the regression coverage.
  `.claude/hooks/post-edit-verify.mjs` (both this repo's own copy and
  `templates/core`'s) resolves the git working-tree root that actually
  contains the edited file (`resolveVerifyRoot`) rather than trusting
  `CLAUDE_PROJECT_DIR`, which Claude Code pins to the session's original
  root and does not move into a worktree -- see the hook's own
  header comment. `finishing-work` and `starting-work` know about a linked
  worktree too: `finishing-work` checks `git worktree list --porcelain` before
  deleting a branch, and only `starting-work` hands the branch step to the
  optional `worktrees` pack's own skill when it's installed. This repo's own
  harness does not **enforce** worktree-only development or automate
  per-worktree dependency installation: the `worktrees` pack ships that
  (`guard-worktree-only.mjs`, `ensure-worktree-deps.mjs`), and this repo has
  not installed it.
- **Adopt mode's `inventory.json` still records `templateRoot` as an absolute
  path, but baseline additions no longer depend on it** (schema 5): they are
  staged at `.groundwork/baseline/` and hash-checked, and `/customize` never
  falls back to `templateRoot` for a schema 5+ inventory. Only a schema 1-4
  inventory still reads additions from it, and Step 0 reports a vanished path
  and asks for a re-run rather than guessing. `report.ts`'s cap estimate reads
  `templateRoot` inside the CLI run itself, where it still exists. Staged
  pack files are inert `.staged` copies, written to a temp sibling and swapped in by rename (never half-written), like
  `baseline/`; the staging refuses a symlinked `.groundwork` or `packs/`
  directory.
- **Adopt mode's post-merge cap counts (in `report.ts`) are an estimate, not
  a reconciliation.** It assumes no name overlap between the baseline's
  agents/skills/hooks and the project's own -- good enough to flag "you may
  go over budget," not precise enough to be the final word; `/customize`'s
  Step 0 confirmation round settles it for real.
- **GitHub settings live outside the repo.** Org-write and secret-write actions
  need a human, not an agent (Claude Code's permission classifier refuses an
  agent's attempt), so they were applied by hand and every item was confirmed
  applied on 2026-10-04. [`docs/github-blueprint.md`](github-blueprint.md)
  holds the exact `gh api` commands; the repo-scope ones are also scripted in
  `monte3l/.github` (`bin/apply-repo-baseline.sh`, `--check` first). The
  SHA-pinning allowlist must cover sub-path actions, so allow
  `googleapis/release-please-action@*` for the shared release workflow. Immutable
  releases are on: the draft-first `release.yml` attaches every asset before
  publishing, and `@monte3l/groundwork@1.1.1` passes `gh release verify`.

  This repository's Advanced Security settings come from the organization's
  `monte3l-default` code security configuration, enforced on the repository;
  that configuration is the source of truth. Read it with
  `gh api repos/monte3l/m3l-groundwork/code-security-configuration` and
  `gh api orgs/monte3l/code-security/configurations/<id>`. Since 2026-11-30
  `monte3l-default` is also the default for new public repositories (it was
  "GitHub recommended", which leaves Dependabot security updates `not_set`).
  Read it with `gh api orgs/monte3l/code-security/configurations/defaults`.
  An owner also turned private vulnerability reporting on in
  `monte3l-default` that day, so a new repository gets it from the default.
