# templates/packs/

Optional add-on bundles, installed **on top of** `templates/core` rather
than folded into it. A pack exists for one of two reasons: an artifact was
generically useful but cut from the baseline purely to hold its hard caps
(≤5 agents, ≤8 skills, ≤10 hooks, ≤3 CI workflows, ≤12 root scripts —
`templates/core`'s own `CLAUDE.md`), or it applies to only some project
kinds and shouldn't tax every bootstrap by default.

## Layout

```
templates/packs/<name>/
├── pack.json      # manifest: see "pack.json fields" below
└── files/         # the pack's own file tree, mirroring the project root
                    # exactly as templates/core/ does -- emitted the same way
```

A pack has no release of its own: it ships inside the CLI tarball, so a change
to one that is user-visible is released by its Conventional Commit type
(`fix(packs): ...` for a fix or a change to existing behaviour,
`feat(packs): ...` for new public surface; there is no changeset). The checklist for working on a pack lives in the source
repository's own `.claude/rules/pack-<name>.md` (m3l-groundwork, not shipped),
not in the pack, since a pack cannot ship a rule (see below).

## The wiring contract

**A pack never edits YAML or JavaScript.** It may add files under `files/`.
**A pack also can't ship a `.claude/rules/*.md` file.** The current harness
grader would accept one, but a pack can be added to a project whose copy of the
grader is from CLI 1.8.2 or earlier. There the structural `claudemd-refs` rule
fails on any rule file `CLAUDE.md` does not name, and a pack has no way to edit
that file (it is not one of the three JSON files below). A pack must not ship
`.claude/CLAUDE.md` either: it would compete with the owner's own
memory file. If a pack needs to state a project-wide
policy, put it in the body of a skill it ships instead — see the `worktrees`
pack's `working-in-worktrees` skill for the pattern.
It may also extend three JSON files the baseline already reads at runtime:
`.claude/settings.json` (hook registrations, and top-level harness settings
such as `statusLine`), `package.json` (`scripts`), and
`bin/lib/verify-steps.packs.json`. That last file holds gate steps, each
keyed to one of the five fixed verify groups
`templates/core/bin/lib/verify-steps.mjs` defines —
`format`/`lint`/`typecheck`/`build`/`test`. A gate registered this way runs
under `pnpm verify`, every `lefthook.yml` `pre-push` lane, and every
`.github/workflows/ci.yml` job automatically. That works because all three
already enumerate groups rather than individual steps.

`pack.json` fields:

- `schemaVersion` — currently `1`.
- `summary` — required: one line of at most 60 characters, non-blank and
  without a line break (`loadPack` rejects anything else), that `--list-packs`
  prints in its table. Display only, so it is deliberately left out of the
  canonical manifest text staging writes and every manifest hash (the
  `--add-pack` ledger's `manifestSha256`, the template history's comparison):
  rewording a summary never makes an installed pack look outdated, and hashes
  recorded before the field existed stay valid.
- `modes` — `["fresh"]` and/or `["fresh", "adopt"]`. By convention,
  "adopt-capable" means an artifact has no dependency on the baseline's exact
  file layout (an agent, most hooks), so it is safe to install into an
  existing project. No check verifies that convention against a pack's
  artifacts; what the CLI checks is `modes` itself. Adopt mode stages every
  pack whatever its `modes`, fresh mode refuses a pack that does not list
  `fresh`, and `--add-pack` checks `modes` against the project's origin: a
  project the CLI bootstrapped needs `fresh` in the pack's `modes`, an
  adopted one needs `adopt`. A pack whose artifacts
  assume a layout can still list `adopt` (`quality` does: its gate assumes a
  flat `src/` and `tests/`); it must then say what to adjust in `adoptNotes`,
  which `/customize` surfaces before installing.
- `budget` — the pack's cap deltas (`agents`/`skills`/`hooks`/`workflows`/
  `scripts`), checked by `caps.test.ts` against what the pack's own `files/` tree
  contains. The test does not compare it to `templates/core`'s counts or to
  the sum of any other packs.
- `requires.paths` — baseline files a pack artifact imports (e.g.
  `.claude/hooks/lib/protected-paths.mjs`). Checked at install time in fresh mode; a
  missing requirement is a hard install error, not a silent partial install.
- `wiring.settings` — a `.claude/settings.json` hook fragment, merged
  append-only and idempotently. Omit it, or leave it `{}`, for a pack that
  registers no hooks.
- `wiring.settingsTopLevel` — top-level `.claude/settings.json` keys that
  aren't hook registrations (`statusLine`, …), planted
  whole. A key the project already defines with a different value is a hard
  install error, never an overwrite; a `hooks` key is refused when the fragment is
  merged (`mergeSettingsTopLevel` in `merge-json.ts`; `loadPack` does not
  check it), since hooks belong in `wiring.settings`. In adopt mode
  `/customize` performs the merge by hand. Optional.
- `wiring.packageScripts` — `package.json` script additions. Most packs need
  none: a gate registers directly as `["node", "bin/check-x.mjs"]` in
  `wiring.verifySteps`, not as a `pnpm` script.
- `wiring.verifySteps` — entries appended to `bin/lib/verify-steps.packs.json`.
- `adoptNotes` — free text surfaced verbatim in `/customize`'s Step 0
  confirmation round when the pack applies to an adopted project.
- `setupSteps` — the exact commands a user must run in the new project after
  the pack is installed and before the first `pnpm verify`, or verify fails
  (for example, `publishing` needs `@changesets/cli` added, since a pack can
  never edit `dependencies`). A non-empty array of single-line, non-empty
  strings; `loadPack` rejects anything else. Fresh mode prints every installed
  pack's steps in one block after its `ready` line. Adopt mode neither prints
  them nor adds them to the inventory (the staged `pack.json` still carries the
  field verbatim): a pack that is adopt-capable and needs setup says so in
  `adoptNotes`. Optional.

## Install path

- **Fresh mode**: the CLI installs a pack directly (`--pack <name>`,
  repeatable) — it wrote the baseline moments ago, so there's no uncertainty
  to defer.
- **Adopt mode**: the CLI never installs a pack. It surveys which packs
  apply and stages their payload at `.groundwork/packs/<name>/`. Later,
  `/customize` confirms the install in **Step 0** (its first, up-front
  confirmation round, before any file is written) and performs it in
  **Round 1** (the first pass of deterministic edits that follows). That
  installation translates `wiring.verifySteps`/`wiring.settings` against
  the project's _real_ gate runner and hook config — read for real by that
  point, not guessed at offline.
- **Add to an existing project**: for a project that is already bootstrapped
  or adopted, `npx @monte3l/groundwork <dir> --add-pack <name>` stages the
  pack at `.groundwork/add-pack/<name>/` with a `plan.json` survey and
  installs nothing. Then `/groundwork:customize add-pack <name>` shows the plan, asks
  before writing anything, installs the pack and records it in
  `.groundwork/installed-packs.json`.

## Available packs

| Pack             | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harness-extras` | Claude Code session hooks: the compaction-handoff hook pair (`PreCompact`, `SessionStart`), the `inject-decision-gate` prompt hook (`UserPromptSubmit`) and a shell portability guard (`PreToolUse` `Bash`). Registers hooks only; no top-level settings keys.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `statusline`     | A five-row `statusLine` (session, model, context, quota, work) plus a `subagent-rows` mod (a project-local plugin, Claude Code 2.1.326+) that draws the agent panel's rows. The only pack that sets a top-level settings key (`statusLine`); a project that already defines it must decide on it, see its `adoptNotes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `quality`        | Two language-level review aids: a per-file size ratchet gate (`check-file-budget.mjs`, a `build`-group verify step) and a read-only `type-design-analyzer` agent. No hooks, no settings. Adopt-capable and recommended for every project kind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `frontend`       | Two aids for a project that builds UI: a read-only `ui-reviewer` agent (a static accessibility review of changed components, markup and styles against WCAG 2.2 at level AA, with anything needing a browser reported as `NOT CHECKED`) and a `new-component` skill that mirrors an existing sibling component's conventions and routes the work through `test-author`, `code-implementer` and `ui-reviewer`. No hooks, no settings, no gate, no framework templates. Adopt-capable; recommended only for the `frontend` kind.                                                                                                                                                                                                                                                                                          |
| `service`        | Two aids for a project that serves an API: a read-only `performance-analyzer` agent (a static review of changed server code for blocking calls, per-request cost and unbounded work, with anything needing profiling or a load test reported as `NOT CHECKED`) and an `api-doc` skill that writes an OpenAPI description from the routes the code defines, using a template inside the skill. No hooks, no settings, no gate, no framework templates. Adopt-capable; recommended only for the `service` kind.                                                                                                                                                                                                                                                                                                           |
| `claude-github`  | Anthropic's official Claude Code GitHub Action: one workflow wired for `@claude` mention-mode and a second that posts an automated Claude review comment on every PR. A pure file drop: no hooks, no gate. The workflows need an auth secret this pack cannot create and the review spends API credits per PR; see its `adoptNotes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `devcontainer`   | An optional dev container that gets every tool from mise: `.devcontainer/` (a digest-pinned base image, only the mise feature, a feature lockfile) plus a `mise.toml` and `mise.lock` pinning Node and pnpm to the baseline's versions. A pure file drop; its one setup step appends the `devcontainers` and `docker` Dependabot entries. Fresh mode only, opt-in for every kind.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `github`         | GitHub-hosted collaboration through the `gh` CLI: three skills — `reviewing-dependabot-prs`, `triaging-scan-alerts`, `watching-pr-checks`. No hooks, no gate, no workflows. `triaging-scan-alerts` needs code scanning turned on; see its `adoptNotes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `publishing`     | A release pipeline: `release.yml` (changesets version-PR / staged, provenance-attested npm publish via trusted publishing), `check-publish-version.mjs` and `check-dts-deps.mjs`. Fresh mode only; see "The wiring contract" above and its `adoptNotes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `licensing`      | An SPDX/REUSE license-header gate: `check-license-headers.mjs` (a `lint`-group verify step) and a `REUSE.toml` template. Fresh mode only: the one-time backfill (`setupSteps`) fails an established project's `pnpm verify` until it has touched every file; see its `adoptNotes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `supply-chain`   | Secret scanning (`gitleaks.yml` with a `.gitleaks.toml`), an OpenSSF Scorecard run (`scorecard.yml`) and an OSV-Scanner vulnerability and malicious-package scan (`osv-scanner.yml`) for any project on GitHub, published or not. A pure file drop of three workflows (read-only apart from the Scorecard job's `security-events` and `id-token` write and the OSV jobs' `security-events` write): no hooks, no settings, no scripts, no gate. Adopt-capable and recommended for every project kind.                                                                                                                                                                                                                                                                                                                    |
| `worktrees`      | Enforces that all src/tests development happens inside an isolated git worktree, on any branch, for any caller: a `working-in-worktrees` skill (start/status/sync/finish/fan-out), a `SessionStart` hook that installs dependencies into a freshly created worktree, a `PreToolUse` guard stricter than the groundwork plugin's `guard-branch-isolation.mjs`/`guard-hub-src-writes.mjs`, a `repair-core-bare.mjs` hook (`SessionStart`, and `PostToolUse` after `EnterWorktree`/`ExitWorktree`/`Agent`) that resets the `core.bare = true` Claude Code's worktree tools are reported to leave in a normal repo's shared config, and a `.worktreeinclude` copying `.env`/`.env.local`/`.env.*.local` into every worktree Claude Code creates. Changes the day-to-day workflow, not just a nicety — see its `adoptNotes`. |
