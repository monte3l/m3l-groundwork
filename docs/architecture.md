# Architecture

A high-level map of how m3l-groundwork is put together, for anyone reading
the project rather than editing it. [`CLAUDE.md`](../CLAUDE.md) is the
detailed, agent-facing reference this document distills from -- follow its
links for anything not covered here.

**In plain terms:** this repository builds two things that work together.
Phase A is a small, offline command-line tool that writes (or reports on)
a project's TypeScript setup and Claude Code configuration. Phase B is a
Claude Code skill, `/customize`, that a person runs afterward inside their
own project to tailor what Phase A wrote and check it against current
upstream advice. The two stay separate on purpose: one has to be
predictable every time it runs, the other has to be free to go look things
up. The sections below walk through each phase's internals in more detail.

## The two-phase split

```
                 ┌─────────────────────────────────────────────────┐
                 │  Phase A -- packages/cli  (deterministic, offline) │
                 └─────────────────────────────────────────────────┘
  target dir ──▶  mode.ts (auto-detect)
                    │
        ┌───────────┴───────────┐
        ▼                       ▼
   FRESH mode               ADOPT mode
   (empty/missing dir)      (existing project dir)
        │                       │
   emit.ts writes           survey/*.ts reads the
   templates/core/          project READ-ONLY, never
   + any --pack             writes it
        │                       │
   git init, pnpm            conflicts.ts diffs the
   install                   baseline against reality
        │                       │
        ▼                       ▼
   a working project      .groundwork/inventory.json
   with the harness        + adoption-report.md
   already installed        + inert .staged copies of baseline
                              additions + staged packs
                            + guarded /customize copy

                 ┌─────────────────────────────────────────────────┐
                 │  Phase B -- packages/plugin  (adaptive, in Claude)│
                 └─────────────────────────────────────────────────┘
   /customize skill, run inside the bootstrapped or adopted project:
     - fresh: interviews the owner, tailors the baseline deterministically
     - adopted: Step 0 reconciles the survey against the real repo first
     - either way: a live guidance sweep over current TypeScript and
       Anthropic sources (typescript-guidance / harness-guidance skills)
```

The split exists because determinism and freshness can't live in one
artifact. Phase A has to be reproducible: same input, same output, no
network call beyond the final install, no LLM in the loop. Phase B has to
go and look at what TypeScript and Anthropic currently recommend, which by
definition can't be baked into a deterministic CLI shipped on some past
date.

## Phase A internals

- **`mode.ts`** decides fresh vs. adopt from the target directory's
  contents; `--fresh`/`--adopt` override it.
- **`emit.ts`** walks a template tree and writes it into the target,
  applying `tokens.ts`'s plain `__KEY__` string substitution -- not a
  templating engine, deliberately (see [`CLAUDE.md`](../CLAUDE.md)).
- `survey/*.ts` (adopt mode) is an index, not an interpretation: each
  collector records verifiable facts (which files exist, their content,
  which keys are set) and never infers a verdict. Anything a collector
  can't parse goes into `ProjectSurvey.undetermined` rather than being
  silently dropped.
- **The harness and toolchain graders** (`src/harness/`, `src/toolchain/`)
  each have two implementations that must stay identical: the TypeScript
  version that feeds the adoption report, and an emitted ESM **twin** --
  a second, separately maintained copy, not a shared library -- that every
  bootstrapped project runs as its own `pnpm verify` step. A
  [parity test](glossary.md#parity-test) runs both against the same
  fixtures and fails if they disagree.
- **`packs.ts`** loads and installs optional bundles from
  `templates/packs/`. A pack only ever adds files and extends three JSON
  files the baseline already reads (`merge-json.ts`) -- never YAML, never
  JavaScript. Fresh mode installs a requested pack directly; adopt mode
  only surveys and stages it under `.groundwork/packs/` for `/customize` to
  install after confirmation. Every staged pack file, and each `pack.json`,
  carries a `.staged` suffix (so no project tool discovers it), and all packs
  are staged together into a temp sibling directory and swapped in by rename (never half-written)
  (`pack-stage.ts`, built on the swap/sweep helpers in `staging.ts` that
  `baseline-stage.ts` shares). `inventory.stagedPacks` records each file's
  original path and `sha256`.
- **`add-pack.ts`** stages packs into a project that is already bootstrapped
  or adopted (`--add-pack <name>`), skipping mode detection. It reads and
  plans everything first (the project's origin and each pack's installation
  status from `pack-installation.ts`, file conflicts, wiring observations,
  required paths and caps), refuses before any write, then stages each pack
  on its own into `.groundwork/add-pack/<name>/` with the same `.staged`
  convention and the same atomic swap (`staging.ts`), writing the
  `plan.json` survey last. It never installs and never writes anything else;
  `/customize add-pack` installs from the staged copy.
- **`lock.ts` and `record-bootstrap.ts`** record a fresh bootstrap. After the
  baseline, the packs and the `/customize` skill are written, and before
  `git init`, `record-bootstrap.ts` copies every file it wrote to
  `.groundwork/base/<path>.base`, writes the pack ledger (`via: "fresh"`) and
  writes `groundwork.lock.json` last, so the lock's presence means the record
  is complete. A symlinked `.groundwork` is refused before the first write.
  Adopt mode never touches any of it. `lock.ts` is the lock's schema:
  `parseLock` is strict, and `readLock` never throws.
- **`update-base.ts` and `check-update.ts`** back `--check-update`, which is
  read-only, offline (unless `--fetch-base`) and never mentions what it would write. `resolveUpdateBase`
  picks the release the project was installed from: `--base-version`, else the
  lock's `baseVersion`, else inference. Inference compares the project's files
  with the file hashes of each release in the shipped template history, plus the
  running CLI's own live templates as the newest candidate, and takes the one
  that matches the most files (at least five); a tie goes to the oldest release
  and adds a note, because over-reporting is safer than a false "up to date". A
  tarball's history never holds its own release (a release is recorded in the
  history after it ships), so a base equal to or above the running version needs
  no history entry. `diffAgainstHistory` compares the base release's recorded
  hashes with the ones the running CLI's templates produce (raw bytes, no token
  substitution, the same keys the history generator wrote) and counts changed,
  added and removed files, skipping the lock's `skip` list and `declined` and
  `removed` entries (a file removed upstream counts when the lock marks it
  `installed` or `kept`). It then does the same for each ledger-listed pack at
  its own recorded release. `runCheckUpdate` builds the whole report first and
  prints it once, so an error never leaves partial output: `buildReport`
  returns a structured `CheckUpdateReport` and the pure `renderCheckUpdate`
  lays it out (verdict first, then `Upstream changes`, the files an update
  would touch, `Notes` and the exact `Next` command, pinned to the running
  version as `npx @monte3l/groundwork@<cli>` with the directory single-quoted
  for a POSIX shell unless it is only safe characters). A base at or above
  the running version skips only the core comparison, never the packs. The
  verdict names where the base came from (`from --base-version`, `from` the
  lock, or `inferred from your files`), and says how many comparisons were skipped when any were, so a CI script reading only
  the exit code can still be told to look at the notes. `0` is up to date, `3`
  is an update available. `main()` returns that code and
  `bin/m3l-groundwork.mjs` sets `process.exitCode` from it. With `--json` the
  same report is printed as one JSON document by `json-output.ts` (which also
  builds the `--list-packs` documents); the shapes are public, documented in
  the README's `Scripting` section.
- **`update-classify.ts`, `theirs-tree.ts`, `merge-json3.ts` and
  `migrations.ts`** turn "an update exists" into "what it would do to this
  project's files". `theirs-tree.ts` builds the project the running CLI would
  bootstrap, in a temporary directory, with the same code fresh mode runs
  (`emitTemplate`, `installPack`, `installCustomizeSkill`) and the tokens the lock
  recorded. That tree is the single source of "theirs" for every file,
  including the three JSON files pack wiring is merged into. `classifyFile` is the
  decision table: for each path it compares the base (B), the project's file
  (O) and theirs (T) and returns `skip`, `rename`, `current`, `keep` (T equals B,
  so only you changed it, which is how `/customize` tailoring stays yours), `take`
  (O equals B), `merge`, `conflict`, `add`, `delete` or `review`. Rows are checked
  in a fixed order and each carries a default (`apply`, `skip` or `ask`); `review`
  never defaults to `apply`. The base comes from the lock's snapshot under
  `.groundwork/base/` when its hash matches, else the template history's copy
  when its text, tokens applied, hashes to the lock's hash (a deleted snapshot
  costs nothing then), else the lock's hash alone; with no lock, the template
  history at the base version. `merge-json3.ts` merges JSON three ways
  per nested key (arrays are whole values, a prototype-sensitive key is refused,
  comments make a file unmergeable, so it needs a human), so one dependency bump
  does not conflict with the rest of `devDependencies`. `migrations.ts` loads
  `data/migrations.json`, hand-written and version-gated (applied when the base
  is older than `since` and the CLI is at or past it), for renames upstream.
  `classifyProject` never writes, reads project files only through the guarded
  helpers, and turns a symlink, directory or unreadable file into a `review` with a
  note. A freshly bootstrapped project classifies as nothing but `current` and
  `skip` against its own theirs tree, and a test pins that. `--check-update` lists
  the actionable entries grouped by action (every one and its reason with
  `--verbose`) and always removes the temporary tree.
- **`fetch-base.ts` and `tarball.ts`** back `--fetch-base`, the one network
  step of `--check-update` and `--update`. When a base is known only by its hash
  (or `--base-version` was given), `fetchBase` runs `npm pack
@monte3l/groundwork@<x.y.z> --ignore-scripts` (no shell, in a temporary
  directory that is always removed, or named in a warning when removal fails)
  and `readTemplateTarball` reads the gzipped ustar in memory, keeping only
  regular files under `package/templates/` and refusing `..`, absolute or
  backslash paths, links under `package/templates/`, pax and GNU long-name
  headers, a template path that appears twice and anything over 64 MiB. The
  classifier uses a fetched file only for a hash-only base, and only when it
  hashes to the recorded base as published or with the tokens applied; every
  fetch failure is a usage error (exit 2) that writes nothing.
- **`update.ts`** stages an update (`--update`), the same shape as `add-pack.ts`:
  it plans everything first, refuses before any write, then writes the whole
  `.groundwork/update/` directory into a work directory and swaps it in by
  rename (`staging.ts`), `plan.json` last. It shares its refusals and base
  resolution with `--check-update` (`update-common.ts`). For each file the
  classification (`update-classify.ts`) picks what is staged: the new bytes
  under `files/`, a three-way result under `merged/` (JSON through
  `merge-json3.ts`; text through `gitMergeFile` in `git.ts`, which runs
  `git merge-file -p --diff3` on three temporary files outside the project), and
  the base bytes under `base/` when they came from the template history, not
  from the project's own snapshot. A text file that merges with conflicts becomes
  a `conflict` entry whose markers are staged only, never applied; a file git
  cannot merge, binary or non-UTF-8 text, or a missing `git` becomes a `review`
  with all the versions staged. `pack-wiring-diff.ts` compares an outdated
  pack's manifest at its recorded release with the current one, item by item
  (hook by event and command, setting by key, script by name, verify step by id),
  and marks a removed or changed item `removable` only when the project's own
  value still equals the old one. `lock-next.json` is the lock after every
  default is accepted: each file the update brings forward gets the pristine new
  bytes as its base (never the merged text), files left alone keep their old base,
  and its `updatedAt` is the previous lock's (or the epoch) so the plan stays
  deterministic; `--record-update` sets the real time when it writes the lock.
  `plan.json` lists every file, its action and the sha256 of everything staged,
  so a changed or missing file stops the apply step. Two runs on an unchanged
  project give a byte-identical plan apart from `generatedAt`.
- **`assets.ts`** is the one place that locates `templates/` and the plugin
  payload, whether running from the source checkout or a published npm
  tarball -- see its own header comment for why the probe order matters.

## Phase B internals

`packages/plugin/skills/customize/SKILL.md` drives the interview (fresh) or
reconciliation (adopted), then hands off to two guidance skills that each
have full authority over their entire domain (`typescript-guidance`,
`harness-guidance`), not just the facets an interview answer happened to
emphasize. `packages/plugin/src/domain-map.ts` is the structural guarantee
that every file `templates/core/` ships is claimed by exactly one of those
two domains or an explicit **neutral allowlist** -- a list of files (such
as this one) that belong to neither guidance skill's domain and so need no
sweep -- checked by a test that walks the real template tree on every run.

`/customize update` is the second scoped entry, routed the same way to
`update.md`. It reads the `plan.json` and `lock-next.json` that `--update`
staged, verifies every staged file against its hash, shows the plan, refuses
when a path it would touch has uncommitted changes, and applies on a dedicated
`groundwork/update-<from>-to-<to>` branch after the user confirms. It refreshes
its own skill copy last and runs the project gate. Then it runs the CLI's
`--record-update`, which works out from the disk what was applied, kept,
skipped, resolved or deleted, rewrites the lock, the base snapshot and the
ledger entry of every pack the update touched, and deletes
`.groundwork/update/` ([ADR 0004](decisions/0004-record-update-in-the-cli.md)).
The skill passes only what the disk cannot show: `--kept` for a file the owner
kept unchanged, and `--skipped` for one changed since staging that the owner
skipped. It offers a commit and never pushes.

`/customize add-pack <name>` is a scoped entry: a short router in `SKILL.md`
sends it to `add-pack.md`, which skips the interview, the Step 0 reconcile
and Round 2. It reads the `plan.json` the CLI staged, verifies the staged
bytes against their hashes, shows the plan and asks before writing anything.
The install itself lives in `pack-install.md`, shared by adopt Round 1 and
add-pack, so both paths install a staged pack the same way. Its last step
records the pack in `.groundwork/installed-packs.json` (the
[ledger](glossary.md#ledger)), which `/customize` writes and the CLI's
`--list-packs` and `--add-pack` read. Fresh `--pack`, `--register-pack` and
`--record-update` are the CLI's only writers of it: `--register-pack <name>` records a pack whose
files are already present, hashing the project's current copy of each file
and listing the absent ones as `dropped`, and writes nothing else
([ADR 0003](decisions/0003-register-pack-writes-the-ledger.md)).

## Update flow

> [!NOTE]
> Designed in [ADR 0002](decisions/0002-update-stages-three-way.md) and shipped
> across its seven pull requests: the template history and the `outdated` pack
> status, the lock and base snapshot a fresh bootstrap writes, `--check-update`,
> the per-file decision table with the three-way JSON merge, `--update` staging
> and the apply step, `/customize update`.

A project that already adopted groundwork, or was bootstrapped by it, moves to a
newer release in two steps that mirror add-pack: `npx @monte3l/groundwork .
--update` stages a plan, and `/customize update` applies it. The CLI never
writes a project file. `--check-update` reports without staging and exits 3
when an update is available (1 and 2 are the failure and usage codes).

**What is recorded.** Three tracked files in `.groundwork/` give an update a
base to merge against:

- `groundwork.lock.json`: schema 1, the base version, the origin (fresh or
  adopted), the token values, a `skip` list the owner controls, and for each
  managed file its path, source (core, a pack or the skill), the sha256 of its
  pristine token-substituted bytes and a status (`installed`, `kept`,
  `declined` or `removed`). A path the lock does not list falls back to the
  history lookup, so a partial lock is safe.
- `base/<path>.base`: the pristine bytes. The suffix keeps every tool, and
  Claude Code's own `CLAUDE.md` and skill loading, from finding them. Git
  stores an unmodified base as the same blob as the live file.
- `answers.json`: the interview answers, kept agents, plugins and the
  literal retargets Round 1 applied. Only `/customize` writes it.

The ledger (`installed-packs.json`) stays at schema 1 and keeps recording how
each pack was wired. It gains `via: "fresh"` and `"update"`, an optional
`wiring.removed`, and fresh `--pack` now writes entries.

**Where the base comes from**, first hit wins: the snapshot that matches the
lock, the history's text that hashes to the lock's hash (found through the per-path history index, tokens applied; no network), the template history at the
recorded version, the version in the inventory or ledger, the history version
whose hashes match the project's files, then `--fetch-base`, which rebuilds the
exact base from the published tarball. The history
(`packages/cli/data/template-history.json`) ships in the tarball, so the first
update of a project with no lock stays offline.

**Per file**, with base B, ours O and theirs T (the new template with the same
tokens, and for the wiring JSON files merged with each recorded pack's wiring):

| Condition                                 | Action                                       |
| ----------------------------------------- | -------------------------------------------- |
| O equals T                                | `current`                                    |
| T equals B                                | `keep` (this absorbs `/customize` tailoring) |
| O equals B                                | `take`                                       |
| all three differ, base text known         | `merge`, or `conflict` when hunks overlap    |
| all three differ, base known by hash only | `review`, suggesting `--fetch-base`          |
| no base and no history match              | two-way `review`                             |
| absent in ours, new upstream              | `add`                                        |
| removed upstream, O equals B              | `delete`                                     |
| removed upstream, O differs               | `review`, default keep                       |
| a migration renames it                    | `rename`                                     |
| on the lock's `skip` list, or `declined`  | `skip`, or `review` if upstream changed it   |

`git merge-file -p --diff3` merges text (its exit status is the conflict
count; with no git the file becomes `review`). JSON files merge three-way per
nested key, with arrays as whole values, so one dependency bump does not
conflict with the rest of `devDependencies`. Retargets recorded in
`answers.json` are applied to B and T before comparing.

**Staging** writes `.groundwork/update/` in one atomic swap: the new files,
merged results, bases taken from history, staged packs, the current
`/customize` payload and the next lock, then `plan.json` last
(`kind: "m3l-groundwork/update-plan"`, the same conventions as the add-pack
plan). `assertUpdateWriteScope` limits the CLI to that directory.

**Applying** (`/customize update`, `update.md`) verifies every staged hash,
refuses a version skew between the plan and the skill, and refuses when any
path it would touch has uncommitted changes. It then confirms in bulk and per
conflict, switches to its own branch, writes, updates packs through
`pack-install.md`, refreshes the project's `/customize` copy last, rewrites the
lock and base and deletes the staging. A file with conflict markers is never
written.

## Single source of truth for gates

`bin/lib/verify-steps.mjs` is what `pnpm verify`, `lefthook`'s `pre-push`,
and every CI lane job read, keyed by group (`format`/`lint`/`typecheck`/
`build`/`test`) rather than by individual step. The emitted baseline
(`templates/core/bin/lib/verify-steps.mjs`) has the identical shape, plus
`CORE_STEPS` (the array of extra gates only the baseline itself needs, on
top of what every bootstrapped project gets) and pack-contributed steps.
Neither YAML file (`ci.yml`, `lefthook.yml`) ever names an individual step
id -- that's what lets a new gate join every lane at once without touching
either file, and it's also what a structural check (`gate-lane-parity`,
part of the toolchain grader, which scrapes both YAML files as text and
fails if either names a step directly or matrices the lanes) verifies.

## Design system

This repo's own root -- not `templates/core`, which stays brand-neutral for
whatever project adopts it -- uses **m3l-design**, vendored under
`design/`. `design/source/` is a verbatim copy of that design system's DTCG
2025.10 tokens, component CSS and brand book (see
[`design/README.md`](../design/README.md) for provenance); `design/tokens.css`
is vendored with it, and `packages/cli/src/palette.ts` is generated from it by
`bin/build-design-tokens.mjs`, checked for drift by `pnpm verify`'s
`design-tokens` step. The governance model is copy-based, the same
philosophy as Phase A itself: a design system is copied into a project once
rather than imported live, so it can diverge deliberately without that
being a "drift bug."

The CLI's own terminal output (`packages/cli/src/term.ts`) and this repo's
root tooling (`bin/lib/term.mjs`) paint console output in the same palette --
color only on a real TTY, honoring `NO_COLOR`/`FORCE_COLOR`, truecolor or the
nearest ANSI-16 color depending on `COLORTERM`. Piped output stays plain
text either way.

This repo's own docs site (published to
[`https://groundwork.monte3l.com`](https://groundwork.monte3l.com) by
`.github/workflows/docs.yml`, on Cloudflare Workers Static Assets -- see
[`docs/cloudflare-docs.md`](cloudflare-docs.md)) is built by the docs kit, a
restricted, zero-dependency markdown-to-HTML renderer and site builder that
ships inside the vendored m3l-design release (`design/source/docs-kit/`),
configured by `docs.config.mjs` at the repo root and styled with the same
`design/tokens.css`, the vendored component CSS and the kit's own page shell.
The kit's README (`design/source/docs-kit/README.md`) is its contract. The
`docs` verify step, `node design/source/docs-kit/build.mjs --check`,
builds to a throwaway directory and fails, without writing the site, on any
of the following:

- an internal link whose target path does not exist in the repository, or
  escapes it
- a broken same-page anchor, or a cross-page anchor with no matching heading.
  An anchor into a repo markdown file that is not a page (for example
  `CLAUDE.md#releases`) is checked against that file's headings; an anchor
  into a non-markdown file always fails, because it cannot be verified
- a link scheme other than `http:`, `https:` or `mailto:`
- an italic `_x_` or `*x*` emphasis span in any page source (use bold)
- markdown outside the renderer's supported subset, which it throws on
  rather than guessing at
- a generated `_headers` file that exceeds Cloudflare's limits of 100 rule
  blocks or 2,000 characters on any line
- a tracked `*.md` file that is neither a page nor listed in
  `docs.config.mjs`'s `exclude` with a reason, or a stale entry in either
- a `design/` file that no longer matches `design/SHA256SUMS`, or a literal
  colour or length in a stylesheet under `design/local/`
- more than two GitHub alerts in a row in a page source
- a `packages/cli/package.json` `homepage` that is not the site URL

See [`.claude/rules/docs-site.md`](../.claude/rules/docs-site.md) for the
maintainer checklist.

## Inventory schema

Adopt mode writes `.groundwork/inventory.json`, the machine-readable handoff
`/customize`'s Step 0 reads. The current `schemaVersion` is **6**
(`INVENTORY_SCHEMA_VERSION` in `packages/cli/src/inventory.ts`). The survey is
an index, not an interpretation: it records facts the CLI can establish
offline and never a verdict. Anything it could not parse goes into
`survey.undetermined`. `/customize` tolerates an older inventory: below 3 there
is no harness grade, below 4 no toolchain grade, below 5 no `stagedBaseline`,
and below 6 no `survey.harness.pluginLayout`. The file is written atomically,
so its presence means the run completed.

### Top level

| Field                  | Type   | Meaning                                                                            |
| ---------------------- | ------ | ---------------------------------------------------------------------------------- |
| `schemaVersion`        | number | The schema version, currently 6.                                                   |
| `cliVersion`           | string | The CLI's own `package.json` version, or `"unknown"` when it cannot be read.       |
| `generatedAt`          | string | ISO 8601 timestamp of when the inventory was built.                                |
| `modeSignal`           | string | The fact that selected the mode, such as `found package.json` or `--adopt forced`. |
| `templateRoot`         | string | Absolute path of the template tree, in the platform's native form.                 |
| `targetDir`            | string | Absolute path of the adopted project, in the platform's native form.               |
| `survey`               | object | The project survey, described below. Its paths are native, not normalized.         |
| `conflicts`            | array  | Baseline-versus-project file collisions, one entry per baseline file.              |
| `packs`                | array  | One survey per pack, described below.                                              |
| `harnessGrade`         | object | Wiring integrity and rubric quality of the existing harness.                       |
| `harnessConformance`   | object | How far the harness has drifted from the baseline's.                               |
| `toolchainGrade`       | object | Wiring integrity and rubric quality of the TypeScript toolchain.                   |
| `toolchainConformance` | object | How far the toolchain files have drifted from the baseline's.                      |
| `stagedBaseline`       | object | The absent baseline files, staged as inert copies.                                 |
| `stagedPacks`          | array  | Every pack, staged as inert copies.                                                |

Every `relPath` in `conflicts` and `packs[].fileConflicts`, and every path in
`stagedBaseline` and `stagedPacks`, uses `/` on every platform.

### Conflicts, grades and staging

| Field                                        | Type     | Meaning                                                                                                            |
| -------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `conflicts[].relPath`                        | string   | The baseline file's path relative to the project root.                                                             |
| `conflicts[].status`                         | string   | `absent`, `identical` or `divergent`.                                                                              |
| `conflicts[].keyDiffs`                       | string[] | For `package.json` and `tsconfig*.json` only, the top-level keys that differ.                                      |
| `harnessGrade`, `toolchainGrade`             | object   | `findings`, `structural` and `rubric` tallies, and `rubricScore` (1 minus failed over checked).                    |
| `harnessConformance`, `toolchainConformance` | object   | `identical`, `divergent` and `absent` counts plus `divergentFiles` and `absentFiles`. Information, never a defect. |
| `stagedBaseline.dir`                         | string   | Project-relative staging directory, `.groundwork/baseline`.                                                        |
| `stagedBaseline.suffix`                      | string   | The suffix every staged file carries, `.staged`.                                                                   |
| `stagedBaseline.files[]`                     | array    | Each file's `path` (install path), `staged` (name inside `dir`) and `sha256` of the staged bytes.                  |
| `stagedPacks[].name`, `dir`, `suffix`        | string   | A pack's manifest name, its staging directory `.groundwork/packs/<name>`, and `.staged`.                           |
| `stagedPacks[].manifest`, `files[]`          | object   | The staged `pack.json` and the pack's `files/` tree, each as `path`, `staged` and `sha256`.                        |

### Survey

| Field                 | Type     | Meaning                                                                                     |
| --------------------- | -------- | ------------------------------------------------------------------------------------------- |
| `survey.shape`        | object   | Codebase-shape facts, listed below.                                                         |
| `survey.toolchain`    | object   | Toolchain enforcement in effect, listed below.                                              |
| `survey.harness`      | object   | The existing Claude Code harness, listed below.                                             |
| `survey.docs.files[]` | array    | Indexed human-facing docs: `path`, `sizeBytes` and the level 1-3 `headings`, never content. |
| `survey.undetermined` | string[] | Things the survey tried and could not parse or classify.                                    |

| Field                      | Type                | Meaning                                                                                         |
| -------------------------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| `shape.packageManager`     | string              | `npm`, `pnpm`, `yarn`, `bun` or `unknown`, from the lockfile.                                   |
| `shape.monorepoTool`       | string              | `pnpm-workspaces`, `turbo`, `nx`, `lerna`, `npm-workspaces` or `none`.                          |
| `shape.workspaceGlobs`     | string[]            | Workspace package globs the monorepo tool declares.                                             |
| `shape.moduleType`         | string              | `module`, `commonjs` or `unspecified`.                                                          |
| `shape.typescriptVersion`  | string or undefined | The `typescript` version range, verbatim.                                                       |
| `shape.nodeVersionPin`     | object or undefined | The first Node pin found: `source` and verbatim `value`.                                        |
| `shape.sourceLayout`       | string              | `src`, `lib`, `root` or `unknown`.                                                              |
| `shape.testPlacement`      | string              | `tests-dir`, `colocated` or `unknown`.                                                          |
| `shape.kindEvidence`       | object              | `hasExportsMap`, `hasBinField`, `hasMainField` and `frameworkDeps`.                             |
| `toolchain.tsconfig`       | object              | `files` (the extends chain, child first), `effectiveFlags` and `parsed`.                        |
| `toolchain.eslint`         | object              | `configFile`, `flat` and `referencedPlugins`, scraped from source text.                         |
| `toolchain.testRunner`     | object              | `tool` (`vitest`, `jest`, `mocha`, `node-test` or `unknown`) and `configFile`.                  |
| `toolchain.formatter`      | object              | `tool` (`prettier`, `biome` or `unknown`) and `configFile`.                                     |
| `toolchain.gitHooks`       | object              | `manager` (`lefthook`, `husky`, `simple-git-hooks` or `none`), `configFile` and `needsReading`. |
| `toolchain.workflows`      | object              | CI workflow `files` and `needsReading`.                                                         |
| `toolchain.scripts`        | object              | `package.json` scripts, name to command, verbatim.                                              |
| `harness.present`          | boolean             | Whether a `.claude/` directory exists.                                                          |
| `harness.settingsFile`     | string or undefined | `settings.json` when present.                                                                   |
| `harness.agents[]`         | array               | Each agent's `name` and frontmatter `model`.                                                    |
| `harness.skills[]`         | array               | Each skill's `name` and `description`.                                                          |
| `harness.hooks`            | string[]            | Hook script file names under `.claude/hooks/`.                                                  |
| `harness.rules[]`          | array               | Each rule's `name` and `paths` scope text.                                                      |
| `harness.commands`         | string[]            | Command file names under `.claude/commands/`.                                                   |
| `harness.hasSettingsLocal` | boolean             | Whether `.claude/settings.local.json` exists.                                                   |
| `harness.hasClaudeMd`      | boolean             | Whether a root `CLAUDE.md` exists.                                                              |
| `harness.claudeMdHeadings` | string[]            | `CLAUDE.md`'s level 1-3 headings in order.                                                      |
| `harness.pluginLayout`     | object or null      | `null` unless `.claude-plugin/plugin.json` is a regular file; then `manifest` and `components`. |

Fields typed "or undefined" are omitted from the JSON when unset, since
`JSON.stringify` drops them.

### Packs

Each `packs[]` entry is one pack's survey. Adopt mode records the wiring and
never applies it.

| Field                | Type                | Meaning                                                                                                            |
| -------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `name`               | string              | The pack's name, matching its directory.                                                                           |
| `modes`              | string[]            | The CLI modes the pack supports, one or both of `fresh` and `adopt`.                                               |
| `budget`             | object              | The cap delta: `agents`, `skills`, `hooks`, `workflows` and `scripts`.                                             |
| `fileConflicts[]`    | array               | Collisions of the pack's `files/` tree with the target, shaped like `conflicts`.                                   |
| `wiring`             | object              | The pack's declared wiring, verbatim: `settings`, optional `settingsTopLevel`, `packageScripts` and `verifySteps`. |
| `wiringObservations` | string[]            | Index-level facts about how the wiring would land, never a verdict.                                                |
| `adoptNotes`         | string or undefined | The pack's notes for `/customize`.                                                                                 |

## pack.json

Each `templates/packs/<name>/pack.json` is validated by `loadPack` before any
pack is installed or staged. A pack that fails validation is neither.

| Field           | Type     | Rule                                                                                                                                                                                                                                                       |
| --------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | number   | Must be 1.                                                                                                                                                                                                                                                 |
| `name`          | string   | A bare lowercase identifier matching `^[a-z][a-z0-9-]*$`, and equal to the pack's directory name.                                                                                                                                                          |
| `description`   | string   | What the pack ships. Declared by the manifest type, not validated beyond that.                                                                                                                                                                             |
| `summary`       | string   | One non-blank line of at most 60 characters, printed by `--list-packs`. Display only: left out of the staged manifest and every manifest hash.                                                                                                             |
| `modes`         | string[] | Non-empty, each `fresh` or `adopt`.                                                                                                                                                                                                                        |
| `budget`        | object   | Non-negative integers for `agents`, `skills`, `hooks`, `workflows` and `scripts`.                                                                                                                                                                          |
| `requires`      | object   | Optional. `paths` lists files the baseline must already provide.                                                                                                                                                                                           |
| `wiring`        | object   | Required. `settings` and `packageScripts` must be objects, `verifySteps` an array of `id`, `name`, `group` (`format`, `lint`, `typecheck`, `build` or `test`) and a non-empty `cmd`. `settingsTopLevel` is optional. Prototype-sensitive keys are refused. |
| `adoptNotes`    | string   | Optional guidance for `/customize` in adopt mode.                                                                                                                                                                                                          |
| `setupSteps`    | string[] | Optional. Non-empty single-line shell commands a fresh install needs before its first `pnpm verify`.                                                                                                                                                       |

## Trust boundaries and threat model

See [`docs/assurance-case.md`](assurance-case.md) for the security-focused
view of this same architecture: what's trusted, what's untrusted input, and
how each boundary is enforced.

## GitHub setup

See [`docs/github-blueprint.md`](github-blueprint.md) for how this repository
is configured on GitHub's side (rulesets, environments, Actions policy,
security features), what a template repository cannot carry over, and the
checklist for reproducing the setup in a new repository.
