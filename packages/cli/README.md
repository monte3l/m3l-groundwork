<!--
  GENERATED from the root README.md -- do not hand-edit.
  Run `node bin/build-npm-readme.mjs` to regenerate; `--check` (the
  `npm-readme` verify step) fails on drift.
-->

# m3l-groundwork

[![CI](https://github.com/monte3l/m3l-groundwork/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/monte3l/m3l-groundwork/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/monte3l/m3l-groundwork/badge)](https://securityscorecards.dev/viewer/?uri=github.com/monte3l/m3l-groundwork)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/14937/badge)](https://www.bestpractices.dev/projects/14937)
[![OpenSSF Baseline](https://www.bestpractices.dev/projects/14937/baseline)](https://www.bestpractices.dev/projects/14937)
[![Supply chain](https://github.com/monte3l/m3l-groundwork/actions/workflows/supply-chain.yml/badge.svg?branch=main)](https://github.com/monte3l/m3l-groundwork/actions/workflows/supply-chain.yml)
[![REUSE status](https://api.reuse.software/badge/github.com/monte3l/m3l-groundwork)](https://api.reuse.software/info/github.com/monte3l/m3l-groundwork)

m3l-groundwork is a command-line tool that sets up (or reports on) a
TypeScript project's toolchain and [Claude Code](https://docs.claude.com/en/docs/claude-code/overview)
setup, then keeps that setup current with live upstream guidance.

## Who is this for

- Someone starting a **new TypeScript project** who wants a strict
  toolchain and a working Claude Code setup from the first commit, instead
  of assembling both by hand.
- A team with an **existing TypeScript project** who wants an honest,
  read-only report on how it compares to that same baseline, with no risk
  of an automated tool rewriting their repo.
- Anyone who wants their project's Claude Code configuration and
  TypeScript toolchain to stay aligned with current official guidance,
  rather than frozen at whatever was true the day it was set up.

## New to Claude Code or TypeScript?

- [Claude Code documentation](https://docs.claude.com/en/docs/claude-code/overview)
  -- what it is and how to install it.
- [`docs/glossary.md`](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md) -- plain-English definitions of the
  terms used throughout this repo's docs (harness, skill, pack, gate, and
  so on).
- [TypeScript Handbook](https://www.typescriptlang.org/docs/handbook/intro.html)
  -- if TypeScript itself is new to you.

## Quickstart

Install [Node 22+](https://nodejs.org/), [pnpm](https://pnpm.io/installation)
and [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) first
(see ["Requirements"](#requirements) below for exact versions). Nothing is
installed globally: `npx` and `pnpm dlx` fetch the CLI, run it once and leave
only a download cache behind.

**A new project.** Point the CLI at an empty or missing directory:

```bash
# with npx
npx @monte3l/groundwork my-app

# or with pnpm
pnpm dlx @monte3l/groundwork my-app
```

It writes the baseline, then runs `git init` and `pnpm install`. Add
`--pack <name>` to install an optional [pack](#packs) at the same time
(`--list-packs` shows them).

**An existing project.** Run the CLI from the project's root, or pass its path.
It detects that the directory already looks like a project and switches to
adopt mode, which surveys it read-only and never overwrites a project file:

```bash
cd path/to/your-project

# with npx
npx @monte3l/groundwork .

# or with pnpm
pnpm dlx @monte3l/groundwork .
```

It writes a report and staged copies of what it would add, all under
`.groundwork/`.

**Then, in either case,** install the groundwork plugin once and open the
project in Claude Code:

```bash
cd my-app        # or stay in your existing project
claude plugin marketplace add monte3l/m3l-plugins
claude plugin install groundwork@monte3l
claude           # open the project in Claude Code
```

Run `/groundwork:customize` inside Claude Code. For a new project it interviews
you and tailors the baseline. For an existing one it first reconciles the survey
against your repo and confirms each change with you before editing anything.

> [!IMPORTANT]
> The plugin also runs the guard hooks. A new project's `.claude/settings.json`
> names the plugin, but that does not install it, so every contributor runs the
> two `claude plugin` commands once. Until then no guard hook runs. See
> ["The groundwork plugin"](#the-groundwork-plugin).

> [!NOTE]
> Earlier releases shipped on other [dist-tags](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md#dist-tag).
> If you installed a `0.x` release from `next` or a `1.0.0-rc` release from
> `rc`, switch to the default `latest` tag: a prerelease version range never
> crosses to `1.0.0` on its own. See
> ["Versioning policy"](#versioning-policy) below for what counts as the
> CLI's public API, frozen since 1.0.

## What it is

A two-phase bootstrapper. Point it at a directory and it leaves you with a
strict TypeScript toolchain, a Claude Code [harness](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md#harness),
and CI wired to the same gates you run locally.

**Phase A** (`packages/cli`) is deterministic: an offline Node CLI with no
runtime dependencies that writes the baseline. It makes no network call
beyond the final package install (and the opt-in `--fetch-base` of an
update), and the same input always produces the same output.

**Phase B** (`packages/plugin`) is adaptive: the groundwork Claude Code
plugin's [`/groundwork:customize`](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md#customize) skill, which interviews you (or, for an existing project, reconciles the
CLI's survey against the real repo) and then sweeps current official
TypeScript and Anthropic sources, so the result reflects upstream guidance
today rather than whenever this repo last shipped.

They stay two separate phases on purpose, rather than one -- see
[`docs/architecture.md`](https://github.com/monte3l/m3l-groundwork/blob/main/docs/architecture.md#the-two-phase-split) for why.

## Two modes

The mode is auto-detected from the target directory; `--fresh` and `--adopt`
override it. `--add-pack`, `--register-pack`, `--update` and `--record-update`
skip detection: they work on a project that one of the two modes already set up.

| Mode              | When                                                                           | What it does                                                                                                                                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fresh**         | The target is empty or missing                                                 | Writes the full baseline, installs any `--pack`, records what it wrote in `.groundwork/` (a lock, a base snapshot and a pack ledger), runs `git init`, then `pnpm install`.                                                                                                                           |
| **Adopt**         | The target already looks like a project                                        | Surveys it read-only and writes `.groundwork/`: an inventory, a report, inert `.staged` copies of the baseline files it would add (`.groundwork/baseline/`) and of the packs (`.groundwork/packs/`). It writes only under `.groundwork/` and never overwrites a project file.                         |
| **Add-pack**      | `--add-pack <name>` on a bootstrapped or adopted project                       | Stages each named pack as inert `.staged` copies plus a `plan.json` survey under `.groundwork/add-pack/<name>/`, for `/groundwork:customize add-pack` to install. Beyond `add-pack/<name>/` it creates only `.groundwork/` and `.groundwork/add-pack/` when they are absent, and writes nothing else. |
| **Register-pack** | `--register-pack <name>` on a project that already has the pack's files        | Records each named pack in `.groundwork/installed-packs.json` with the hash of every pack file the project has, the absent ones as dropped, and the release those files match. Writes only the ledger, creating `.groundwork/` when it is absent.                                                     |
| **Update**        | `--update` on a bootstrapped or adopted project                                | Stages new files, three-way merges, the new lock and a `plan.json` under `.groundwork/update/`, for `/groundwork:customize update` to apply. It writes nothing outside `.groundwork/update/`.                                                                                                         |
| **Record-update** | `--record-update` after `/groundwork:customize update` applied a staged update | Reads what each file now holds, writes the lock, `.groundwork/base/` and the ledger entries of the packs the update touched, and deletes `.groundwork/update/`. It writes nothing outside `.groundwork/`.                                                                                             |

After an adopt run, `/groundwork:customize` does the real work: it reads the
survey, confirms each change with you, and only then edits your project.

## Packs

A [pack](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md#pack) is an optional bundle of extra files -- an
agent, a hook, a gate -- installed on top of the baseline for projects that
want more than the capped default. A pack never edits YAML or JavaScript;
it only adds files and extends three JSON files the baseline already
reads. See [`templates/packs/README.md`](https://github.com/monte3l/m3l-groundwork/blob/main/templates/packs/README.md) for
the wiring contract.

| Pack             | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harness-extras` | The compaction-handoff hook pair, the decision gate prompt hook and a shell portability guard.                                                                                                                                                                                                                                                                                                                                                                         |
| `statusline`     | A five-row Claude Code status line plus a `subagent-rows` mod for the agent panel (Claude Code 2.1.326+), width-fit to the terminal. Sets the `statusLine` key. Optional m3l-design colors, offered by `/groundwork:customize` and never on by default.                                                                                                                                                                                                                |
| `quality`        | A per-file size ratchet gate over `src/` and `tests/`, and a read-only `type-design-analyzer` review agent. Adopt-capable, recommended for every project kind.                                                                                                                                                                                                                                                                                                         |
| `frontend`       | A read-only `ui-reviewer` accessibility agent (static WCAG 2.2 review) and a `new-component` skill that mirrors a sibling component. Recommended for the `frontend` kind only.                                                                                                                                                                                                                                                                                         |
| `service`        | A read-only `performance-analyzer` agent (static review for blocking calls and unbounded work; profiling is reported as `NOT CHECKED`) and an `api-doc` skill that writes an OpenAPI description from the routes the code defines. Recommended for the `service` kind only.                                                                                                                                                                                            |
| `claude-github`  | Anthropic's official Claude Code GitHub Action as two workflows: `@claude` mention-mode and an automated PR-review comment on every pull request -- no hooks, no gate. Needs an auth secret the pack cannot create, and the review spends API credits per PR.                                                                                                                                                                                                          |
| `devcontainer`   | An optional dev container that gets every tool from mise: `.devcontainer/` (a digest-pinned base image, only the mise feature, a feature lockfile) plus a `mise.toml` and `mise.lock` pinning Node and pnpm to the baseline's versions. A pure file drop; its one setup step appends the `devcontainers` and `docker` Dependabot entries. Fresh mode only, opt-in for every kind.                                                                                      |
| `github`         | Three `gh`-CLI skills (Dependabot PR triage, scan-alert triage, PR-check watching) -- no hooks, no gate, no workflows.                                                                                                                                                                                                                                                                                                                                                 |
| `publishing`     | A release pipeline (changesets version-PR / staged, provenance-attested npm publish via trusted publishing). Fresh mode only.                                                                                                                                                                                                                                                                                                                                          |
| `licensing`      | An SPDX/REUSE license-header gate (`check-license-headers.mjs`, a `lint`-group verify step) and a `REUSE.toml` template. Fresh mode only, because the one-time backfill fails an established project's `pnpm verify`.                                                                                                                                                                                                                                                  |
| `supply-chain`   | Secret scanning (`gitleaks.yml`), an OpenSSF Scorecard run (`scorecard.yml`) and a vulnerability and malicious-package scan (`osv-scanner.yml`) for any GitHub project, published or not. Three workflows (read-only apart from the Scorecard job's `security-events` and `id-token` write and the OSV jobs' `security-events` write), adopt-capable, recommended for every project kind.                                                                              |
| `worktrees`      | Enforces that all src/tests development happens inside an isolated git worktree, on any branch, for any caller: a `working-in-worktrees` skill (start/status/sync/finish/fan-out), a dependency-install backstop hook, a guard stricter than the baseline's own branch/hub guards, and a `.worktreeinclude` copying `.env`/`.env.local`/`.env.*.local` into every worktree Claude Code creates. Changes the day-to-day workflow -- opt-in, not recommended by default. |

In fresh mode `--pack` installs a pack directly and records it in the ledger. In adopt mode the CLI only
surveys which packs apply and stages them under `.groundwork/packs/` (and
the baseline files it would add under `.groundwork/baseline/`);
`/groundwork:customize` installs from there after you confirm.

To add a pack to a project that is already set up, run
`npx @monte3l/groundwork . --add-pack <name>`, then
`/groundwork:customize add-pack <name>` in Claude Code. The CLI only stages the
pack. The skill shows its plan, asks before writing anything, installs it, and records it in
`.groundwork/installed-packs.json`, a ledger to commit so every clone knows
which packs the project has.

A pack whose files are already in the project, but which the ledger does not
list, can be recorded without reinstalling it:
`npx @monte3l/groundwork . --register-pack <name>`. It writes only
`.groundwork/installed-packs.json` and changes no project file. Each file the
pack ships is recorded with the hash of the copy the project has now, so a file
you tailored shows as a local change in a later update instead of being
replaced. A file of the pack that the project does not have is recorded as
dropped, and an update never adds it back on its own. Commit the ledger
afterwards. A pack none of
whose files are present is refused: install it with `--add-pack` instead.

`--list-packs <dir>` marks a pack **outdated** when the ledger says it was
installed by an older release and the pack has changed since. The check is
offline: the CLI ships a history of every release's pack files. To refresh an
outdated pack, stage it again with `npx @monte3l/groundwork . --add-pack <name>
--reinstall` and run `/groundwork:customize add-pack <name>`. A pack the ledger does not
list is never reported as outdated; record it first with `--register-pack`.

## Updating a project

When a new release ships, a project that is already set up updates in three steps:
check, stage, apply. Nothing touches your files until you confirm in Claude Code.

To see whether the whole project is behind, run
`npx @monte3l/groundwork <dir> --check-update`. It compares the template files
of the release your project was installed from (the base, read from
`.groundwork/groundwork.lock.json`; a project with no lock is matched to the
closest release, or you pass `--base-version`) with the ones the running CLI
ships, and counts what changed, was added or was removed upstream, plus any
outdated packs. A project installed by the running release reads as up to date.
It writes nothing to your project and needs no network unless you add
`--fetch-base` (see below).

The first line is the verdict, for example
`Update available: 1.4.0 -> 1.6.1 (base from .groundwork/groundwork.lock.json)`
or `Up to date: base 1.6.1 (from .groundwork/groundwork.lock.json), CLI 1.6.1`;
a base matched to the closest release reads `(base inferred from your files)`.
Then come up to four sections, each printed only when it has something to say:

- `Upstream changes`: how many files changed, were added or were removed in the
  core templates and in each installed pack.
- `What an update would do to your files`: the files grouped by what an update
  would do to them, for example `update cleanly (4)`, `need a merge (2)` and
  `conflict (1)`, each followed by up to ten paths. Files you never touched
  update cleanly, files you changed and groundwork changed too need a merge, a
  `package.json` or settings file that both sides changed is merged key by key (a
  dependency bump no longer conflicts with the rest of `devDependencies`) and only
  conflicts on a key both sides changed, and files you changed but groundwork did
  not are left alone and not listed. Files that `/groundwork:customize` tailored for you,
  such as a `pnpm` command rewritten to `npm`, stay yours unless groundwork also
  changed them. Add `--verbose` to list every file with the reason for its group.
- `Notes`: every comparison that could not run, including the preview of what an
  update would do. Repeated notes of the same kind (files with no usable base
  copy, saved base copies that do not match the lock, files that could not be
  read, packs that are not in the ledger, packs that could not be classified)
  merge into one counted entry that names the first five and says how many more
  (`--verbose` names them all); every other note is its own entry.
- `Next`: only when an update is available, the exact `--update` command to run,
  pinned to the release that ran the check
  (`npx @monte3l/groundwork@1.6.1 ./my-project --update`), with the directory
  single-quoted when it holds a space or another shell character, repeating
  `--base-version`, and adding `--fetch-base` when you passed it or when some
  file's base is known only by its hash; then `/groundwork:customize update`.

When comparisons were skipped the verdict says so
(`Up to date, but 2 comparison(s) were skipped -- see Notes`), so a bare "up to
date" never hides a skipped check. When the templates changed upstream but your
files already match or keep them, the verdict says that too and the exit code
stays `0`. Exit `0` means up to date and exit `3` means an update is available,
so a CI job or a hook can act on it. Run it with `@latest` to compare against the newest release.

To stage the update, run `npx @monte3l/groundwork <dir> --update`, the same
two-step shape as adding a pack: the CLI stages and `/groundwork:customize update`
applies.
The CLI writes only under `.groundwork/update/` (the emitted project's
`.gitignore` ignores it) and never changes your files. For each file it stages
the new version, the three-way result where both sides changed it (text files go
through `git merge-file`, JSON files merge key by key), the new lock, the
current customize skill files and a `plan.json` listing every file, what
would happen to it and the hash of everything staged, written last. A file with
conflicting changes is staged with conflict markers for you to resolve, and is
never applied with markers in it. Running it twice on an unchanged project gives
the same plan, so a teammate can re-run it and compare. When nothing would
change, it prints `already up to date` and writes nothing.

Then run `/groundwork:customize update` in Claude Code, with the
[groundwork plugin](#the-groundwork-plugin) installed. It checks the plan and the
hash of every staged file, shows you the plan, and refuses to go on when any file it
would touch has uncommitted changes (unrelated dirty files are fine). It then
creates a branch `groundwork/update-<from>-to-<to>`, asks once for the
defaults and once more for each conflict, review or rename (keep yours, take
groundwork's, resolve together, or skip), applies the files and any outdated
packs, and runs your project's gate. A project that still has its own
`/customize` copy from 1.x gets that copy refreshed or removed last. To record
the result it runs `npx @monte3l/groundwork . --record-update`, which reads what
each file now holds, writes the new lock, base snapshot and pack ledger, and
deletes `.groundwork/update/`. It offers a commit but never pushes. Commit
`.groundwork/groundwork.lock.json`, `.groundwork/base/` and
`.groundwork/installed-packs.json`, so teammates share the same update state.
Choices you made earlier (kept or declined files) are remembered and are not
asked again unless groundwork changed that file since.

A project set up by a 1.x release has its own copies of the guard hooks and of
the `/customize` skill. An update keeps and refreshes them until you say the
plugin that replaces them is installed, with `--update --plugin-installed`. See
["Upgrading to 2.0.0"](#upgrading-to-200).

A file you and groundwork both changed needs its base text to merge. When that
base is known only by its hash (its `.groundwork/base/` copy is missing and the
shipped history keeps no text for it), the file is left for review. Add
`--fetch-base` to `--check-update` or `--update` to fetch that exact release
with `npm pack` and merge against its files instead. It is the only network step
of either command and needs `npm`; it runs only when some base is known only by
its hash or you pass `--base-version`, a fetched file is used only when it
matches the recorded hash, and `plan.json` records whether a fetch ran
(`base.fetched`).

### Updating from 1.11.2 or earlier

> [!WARNING]
> Take the new file `bin/install-hooks.mjs` and the changed `prepare` script in
> `package.json` together, or leave both. With the script line but without the
> file, `pnpm verify` and every fresh `pnpm install` (a new clone, CI) fail with
> `Cannot find module`. An install in your own checkout can still print
> `Already up to date`, so the problem may first show up in CI.

Applying the defaults takes both. If you already have the line without the file,
repair it in one of two ways:

| To                  | Do this                                                                                                                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Get the file        | Run `npx @monte3l/groundwork@latest . --update`, then `/groundwork:customize update`, and take `bin/install-hooks.mjs`. A file you chose to **keep yours** on is not offered again, so use the other way |
| Do without the file | Set `prepare` in `package.json` back to `lefthook install`                                                                                                                                               |

## Flags

| Flag                     | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--name <project-name>`  | Override the project name (default: the target directory's basename).                                                                                                                                                                                                                                                                                                                                                                      |
| `--skip-install`         | Skip the final `pnpm install` (fresh mode only).                                                                                                                                                                                                                                                                                                                                                                                           |
| `--force`                | Overwrite a non-empty target directory (fresh mode only).                                                                                                                                                                                                                                                                                                                                                                                  |
| `--adopt`                | Force adopt mode, even if the target looks empty.                                                                                                                                                                                                                                                                                                                                                                                          |
| `--fresh`                | Force fresh mode, even if the target looks like an existing project.                                                                                                                                                                                                                                                                                                                                                                       |
| `--pack <name>`          | Install an opt-in pack from `templates/packs/` (fresh mode only; repeatable).                                                                                                                                                                                                                                                                                                                                                              |
| `--add-pack <name>`      | Stage a pack into an already bootstrapped or adopted project, under `.groundwork/add-pack/<name>/`, for `/groundwork:customize add-pack` to install (repeatable). Creates `.groundwork/` and `.groundwork/add-pack/` if absent; writes nothing else.                                                                                                                                                                                       |
| `--register-pack <name>` | Record a pack whose files are already in the project, writing only `.groundwork/installed-packs.json` (repeatable).                                                                                                                                                                                                                                                                                                                        |
| `--reinstall`            | With `--add-pack`: stage a pack the project already has installed.                                                                                                                                                                                                                                                                                                                                                                         |
| `--list-packs [<dir>]`   | Print a table of every available pack (its modes and a one-line summary) and exit. With a directory, print instead each pack's status in that project (installed, outdated, damaged, partial, not installed or undetermined) and what a damaged, partial or outdated one is missing, without writing anything. A pack the project's ledger lists but whose files are missing reads `damaged`; `--add-pack <name> --reinstall` restages it. |
| `--check-update`         | Report whether the running CLI's templates differ from the release this project was installed from, without writing anything. Exit `0` when up to date, `3` when an update is available. Needs a directory. Works offline unless `--fetch-base` is given.                                                                                                                                                                                  |
| `--base-version <x.y.z>` | With `--check-update` or `--update`: use this release as the base instead of the one the lock records (or the closest match, when the project has no lock).                                                                                                                                                                                                                                                                                |
| `--fetch-base`           | With `--check-update` or `--update`: when a file's base is known only by its hash (or with `--base-version`), fetch that release with `npm pack` and compare against its files. The only network step of an update; needs `npm`.                                                                                                                                                                                                           |
| `--verbose`              | With `--check-update`: list every file an update would touch, with its reason, and every subject of a merged note.                                                                                                                                                                                                                                                                                                                         |
| `--json`                 | With `--list-packs` or `--check-update`: print one JSON document on stdout instead of the text (see [Scripting](#scripting)). With any other command it is a usage error (exit `2`); `--json --help` and `--json --version` still print the text.                                                                                                                                                                                          |
| `--update`               | Stage an update for a project that is already set up, under `.groundwork/update/`: the new files, three-way merge results, the new lock and a plan. Writes nothing else; `/groundwork:customize update` applies it. Needs a directory.                                                                                                                                                                                                     |
| `--plugin-installed`     | With `--update`: you installed the groundwork plugin, so the update also removes the unedited guard hooks and `/customize` copy it replaces. Without it, an update keeps them.                                                                                                                                                                                                                                                             |
| `--record-update`        | Record an update `/groundwork:customize update` applied: works out from each file's hash what was applied, kept, skipped, resolved or deleted, then writes the lock, `.groundwork/base/` and the ledger entry of each pack the update touched, and deletes `.groundwork/update/`. Writes only under `.groundwork/`. Must be the release that staged the plan.                                                                              |
| `--kept <path>`          | With `--record-update`: you kept your unchanged copy of this file rather than skipping it, so the lock records it `kept` (repeatable).                                                                                                                                                                                                                                                                                                     |
| `--skipped <path>`       | With `--record-update`: you skipped this file, which changed since the update was staged, rather than resolving it (repeatable).                                                                                                                                                                                                                                                                                                           |
| `--help`, `--version`    | Print usage, or the CLI's version.                                                                                                                                                                                                                                                                                                                                                                                                         |

An unexpected failure (anything that is not a bad invocation) prints its
error name before the message, for example `TypeError: ...`. Set `M3L_DEBUG`
to any non-empty value to also print its stack trace.

## Scripting

Add `--json` to `--list-packs`, `--list-packs <dir>` or `--check-update` to get
one pretty-printed JSON document on stdout instead of the text, for a script or
a CI job to read. Stdout then holds exactly that document and nothing else;
warnings and errors stay on stderr with the usual exit codes (`2` for a bad
invocation, `1` for a runtime failure, in which case stdout is empty), and
`--check-update --json` still exits `0` when up to date and `3` when an update
is available. `--help` and `--version` print their text even with `--json`.
Strings carry the project's raw text (JSON escapes control characters), and
lists are complete: nothing is capped or truncated as in the text form.

Every document starts with the same three fields: `schemaVersion` (`1`),
`command` (`"list-packs"` or `"check-update"`) and `cliVersion` (the running
CLI's version).

`--list-packs --json` adds `packs`, every available pack in catalogue order:

```json
{
  "schemaVersion": 1,
  "command": "list-packs",
  "cliVersion": "1.6.1",
  "packs": [
    {
      "name": "quality",
      "modes": ["fresh", "adopt"],
      "summary": "File-size ratchet gate and a type-design review agent",
      "description": "..."
    }
  ]
}
```

`--list-packs <dir> --json` adds `project` (`origin`: `adopted`,
`bootstrapped`, `interrupted-adopt` or `unknown`, and the `evidence` for it),
`packs` (each with the four catalogue fields, then `status`: `installed`,
`outdated`, `damaged` (listed in the ledger, but a file is missing), `partial`,
`not-installed` or `undetermined`; `source`: `ledger` or
`detected`; `ledgerVersion`, present only for an `outdated` pack: the CLI
version its ledger entry records; every
file under `files.present`, `files.absent` and `files.modified`; and `wiring`:
`complete`, `partial`, `absent`, `not-applicable` or `unknown`) and `notes`, the
sentences the text form prints as `note:` lines:

```json
{
  "schemaVersion": 1,
  "command": "list-packs",
  "cliVersion": "1.6.1",
  "project": { "origin": "bootstrapped", "evidence": ["..."] },
  "packs": [
    {
      "name": "quality",
      "modes": ["fresh", "adopt"],
      "summary": "...",
      "description": "...",
      "status": "installed",
      "source": "ledger",
      "files": { "present": ["..."], "absent": [], "modified": [] },
      "wiring": "complete"
    }
  ],
  "notes": []
}
```

`--check-update --json` adds `status` (`update-available` exactly when the exit
code is `3`, otherwise `up-to-date`), `base` (`version`, and `source`: `flag`,
`lock` or `inferred`), `upstream` (`core` counts, or `null` when the core
templates did not differ, and one entry per differing pack), `files` (every
file an update would act on, in the order it was classified, with `path`,
`action`: `take`, `merge`, `conflict`, `review`, `add`, `delete` or `rename`,
`reason`, and `renamedTo` for a rename; `--verbose` changes nothing here),
`notes` (each note on its own, never merged: `kind`, `subject` when it has one,
and `text`; `kind` is `base-hash-only`, `base-snapshot-mismatch`,
`unreadable-file`, `pack-not-ledgered`, `pack-unclassified`, or `other` for a
plain note with no subject, and new kinds may be added without bumping
`schemaVersion`; exact duplicates appear once),
`skipped` and `changedUpstreamFiles` (counts), and `next`: `{ "command": ... }`,
the same `--update` command the text prints under `Next`, or `null` when no
update is available:

```json
{
  "schemaVersion": 1,
  "command": "check-update",
  "cliVersion": "1.6.1",
  "status": "update-available",
  "base": { "version": "1.4.0", "source": "lock" },
  "upstream": {
    "core": { "changed": 3, "added": 1, "removed": 0 },
    "packs": [
      {
        "name": "quality",
        "changed": 1,
        "added": 0,
        "removed": 0,
        "manifestChanged": false
      }
    ]
  },
  "files": [
    {
      "path": "lefthook.yml",
      "action": "take",
      "reason": "..."
    }
  ],
  "notes": [],
  "skipped": 0,
  "changedUpstreamFiles": 5,
  "next": { "command": "npx @monte3l/groundwork@1.6.1 ./my-project --update" }
}
```

A few things a script should know:

- Strings are the project's raw text. JSON escapes control characters, but once
  a script decodes a string and prints it to a terminal, it should escape
  control characters itself.
- `skipped` counts every comparison that was skipped; it is not
  `notes.length`. Exact duplicates are removed from `notes`, and several
  skipped files of one kind each keep their own note there.
- An `up-to-date` result with `skipped` above `0` means some comparisons did
  not run, as the text form says in its verdict.
- An error is never a JSON document: it is plain text on stderr, with exit `2`
  for a usage error or `1` for a runtime failure, and stdout stays empty.
- `--verbose` has no effect with `--json`: the document is always complete.

The shapes are covered by the [Versioning policy](#versioning-policy).
`schemaVersion` is `1`. Adding a field or a new value to a field that lists
its values keeps it at `1`, so a reader should ignore fields it does not know.
Renaming or removing a field, or changing what one means, bumps
`schemaVersion` and ships as a breaking change.

## Requirements

- **Node 22+**. `.node-version` is the authority (26, the Active LTS); CI also
  runs Node 24 and 22.
- **pnpm**. Fresh mode ends with a `pnpm install` in the new project (skip it
  with `--skip-install`), and this repo pins 12.24.0 through `packageManager`.
- **git**.
- **npm**, only for `--fetch-base`, which fetches a published release with
  `npm pack`: the only network step of `--check-update` and `--update`.
- **Claude Code**, for Phase B only. The CLI itself does not need it.

## Install and run

The Quickstart above covers the common case. Here are two other ways to
run this project.

To run it from a checkout instead (or to work on it), build it and call the
built entry point directly:

```bash
git clone https://github.com/monte3l/m3l-groundwork.git
cd m3l-groundwork
pnpm install
pnpm build

node packages/cli/bin/m3l-groundwork.mjs ../my-new-project
```

### The groundwork plugin

The `groundwork` Claude Code plugin ships the `/groundwork:customize` skill and
the nine guard hooks. The CLI copies neither into your project, so each
contributor installs the plugin once:

```bash
claude plugin marketplace add monte3l/m3l-plugins
claude plugin install groundwork@monte3l
```

```text
/plugin marketplace add monte3l/m3l-plugins
/plugin install groundwork@monte3l
```

The first pair runs in your shell, the second inside a Claude Code session. Add
`--scope project` to the install command to record the plugin in the project's
`.claude/settings.json`, which a fresh project already does.

- **Naming the plugin in `settings.json` does not install it.** Until a
  contributor runs the commands above, no guard hook runs for them.
- **A cloud session does not add a marketplace that a repository's settings
  declare** ([plugins for your organization](https://code.claude.com/docs/en/plugins/org)),
  so expect no guards there.
- **The guards act only where a project opts in:** it carries
  `.groundwork/groundwork.lock.json`, or its shared `.claude/settings.json` enables
  `groundwork@monte3l`. A guard also stands down where the project has and
  registers its own copy of the same hook, so nothing runs twice.

Settings and management are in the
[plugin README](https://github.com/monte3l/m3l-groundwork/blob/main/packages/plugin/README.md).

`npx` leaves nothing installed globally -- it only populates its own
download cache (`npm cache clean` clears it, if you want that back too).

## What a fresh bootstrap gives you

```
my-new-project/
├── src/, tests/           # placeholder entry point and test
├── tsconfig*.json         # strict flags, split into base / tooling / build
├── eslint.config.js       # typescript-eslint, flat config
├── vitest.config.ts       # v8 coverage with a per-file gate
├── lefthook.yml           # pre-commit, commit-msg and pre-push hooks
├── bin/verify.mjs         # runs the same five gate groups CI runs
├── .github/workflows/     # ci, dependency-review, security-audit
├── .claude/               # agents, skills, hooks, rules, settings.json
├── CLAUDE.md              # the agent-facing project guide
├── docs/research/         # living trackers for the guidance sweeps
└── .groundwork/           # what was installed: lock, base snapshot, pack ledger
```

`.groundwork/` is what a later update measures against, so commit it:
`groundwork.lock.json` lists every file groundwork wrote with the release it
came from and the hash of its pristine bytes, `base/<path>.base` holds those
pristine bytes (the `.base` suffix keeps every tool and Claude Code from
reading them as live files), and `installed-packs.json` records each `--pack`
you chose. The lock also names `README.md` in a `skip` list, because it is
yours to rewrite. Nothing in `.groundwork/` is loaded as code or context.

`pnpm verify` runs the same five [groups](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md#verify-group)
(`format`, `lint`, `typecheck`, `build`, `test`) that the pre-push hook and
CI run, all read from one list in `bin/lib/verify-steps.mjs`. The baseline
is also graded by two offline checks, one for the harness and one for the
toolchain, that run as part of `pnpm verify`.

The baseline is deliberately [capped](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md#cap): at most 5
agents, 8 skills, 10 hooks, 3 CI workflows and 12 root scripts. Anything
useful beyond that ships as a pack instead. Only one hook,
`post-edit-verify.mjs`, is a file in the project; the guard hooks come from the
[groundwork plugin](#the-groundwork-plugin).

Before it writes anything, fresh mode checks that no directory component of a
destination below the target directory, and no existing file the baseline or a
`--pack` would write, is a symlink (or a non-directory where a directory is
needed). If one is, it refuses and writes nothing. The target directory itself
and its ancestors are not checked, and neither are the `.git` directory
`git init` creates and the `node_modules` the install step fills: a symlink
there is followed.

## Then run /groundwork:customize

With the [groundwork plugin](#the-groundwork-plugin) installed, open the project
in Claude Code and run `/groundwork:customize`.

- **Fresh project:** a short interview (project kind, runtime target, test
  strictness, CI depth) tailors the baseline, then a guidance sweep checks the
  result against current upstream sources.
- **Adopted project:** Step 0 reconciles the survey against the real repo and
  confirms each change before anything is written, then the same guidance
  sweep runs.

## Working on this repo

`pnpm verify` runs every gate. The pre-push hook and CI run the same five
groups by name, so anything `pnpm verify` catches, CI catches too. CI adds
the end-to-end jobs on top (`pnpm test:e2e` on Linux and macOS), a Node-current
verify run and a DCO check, all rolled up by the `verify` job. `pnpm test:e2e`
is the real acceptance test: it
bootstraps throwaway projects with the built CLI and runs their own
`pnpm verify`. It is slow and touches the network, so it is not part of
`pnpm verify`; run it yourself after any change to `packages/cli/src/`,
`templates/core/` or the customize skill. `pnpm eval` makes paid model
calls and never runs in CI.

See [`CONTRIBUTING.md`](https://github.com/monte3l/m3l-groundwork/blob/main/CONTRIBUTING.md) for the full setup and PR workflow.

### Releasing

See [`CONTRIBUTING.md`](https://github.com/monte3l/m3l-groundwork/blob/main/CONTRIBUTING.md#releasing) for how
`@monte3l/groundwork` is released, published, and verified, and
[`CLAUDE.md`](https://github.com/monte3l/m3l-groundwork/blob/main/CLAUDE.md#releases) for the full design.

The groundwork plugin has no release of its own. The central
`monte3l/m3l-plugins` marketplace lists it pinned to a CLI release tag
(`@monte3l/groundwork@X.Y.Z`), so a plugin change reaches marketplace users
only after the next CLI release **and** a pin-bump PR in `monte3l/m3l-plugins`.

[`CLAUDE.md`](https://github.com/monte3l/m3l-groundwork/blob/main/CLAUDE.md) is the full reference: architecture, the command
table, conventions, and known gaps.

### Project docs

- [`CONTRIBUTING.md`](https://github.com/monte3l/m3l-groundwork/blob/main/CONTRIBUTING.md) -- how to contribute.
- [`GOVERNANCE.md`](https://github.com/monte3l/m3l-groundwork/blob/main/GOVERNANCE.md) -- decision-making, roles, and access
  continuity.
- [`ROADMAP.md`](https://github.com/monte3l/m3l-groundwork/blob/main/ROADMAP.md) -- what's planned, and what isn't.
- [`SECURITY.md`](https://github.com/monte3l/m3l-groundwork/blob/main/SECURITY.md) -- reporting a vulnerability, and how to
  verify a release.
- [`docs/architecture.md`](https://github.com/monte3l/m3l-groundwork/blob/main/docs/architecture.md) -- a high-level map of the
  two phases.
- [`docs/assurance-case.md`](https://github.com/monte3l/m3l-groundwork/blob/main/docs/assurance-case.md) -- the threat model and
  security design argument.
- [`docs/glossary.md`](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md) -- plain-English definitions of
  this repo's jargon.
- [`CODE_OF_CONDUCT.md`](https://github.com/monte3l/m3l-groundwork/blob/main/CODE_OF_CONDUCT.md).

### Exit codes and failure behaviour

Exit `2` is a bad invocation, raised before anything is written. Exit `1` is
everything else that goes wrong at run time. Exit `3` is only ever returned by
`--check-update`, and means an update is available; it is not a failure.

| Situation                                                                                                                                                                                                                                                                                                                                                                                              | Exit | What happens / what to do                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unrecognized flag, missing flag value, repeated `--name`, missing or extra target argument                                                                                                                                                                                                                                                                                                             | 2    | Prints the error and a pointer to `--help`.                                                                                                                                                       |
| `--adopt` with `--fresh`                                                                                                                                                                                                                                                                                                                                                                               | 2    | The two are mutually exclusive.                                                                                                                                                                   |
| `--name` is not a valid npm package name, or a `--pack` value is not a valid pack name                                                                                                                                                                                                                                                                                                                 | 2    | Prints the rule it broke and a pointer to `--help`.                                                                                                                                               |
| Unknown `--pack`                                                                                                                                                                                                                                                                                                                                                                                       | 2    | Lists the available packs.                                                                                                                                                                        |
| `--pack` for a pack without fresh mode                                                                                                                                                                                                                                                                                                                                                                 | 2    | Says the pack does not support fresh mode and lists its modes.                                                                                                                                    |
| Adopt mode with `--adopt` and a missing target directory, `--force` or `--pack`                                                                                                                                                                                                                                                                                                                        | 2    | Adopt never overwrites project files and surveys every pack itself; run `/groundwork:customize` to install a pack.                                                                                |
| Windows, fresh mode                                                                                                                                                                                                                                                                                                                                                                                    | 1    | Refuses before writing anything: Linux and macOS only. Adopt mode, `--help`, `--version` and `--list-packs` still run.                                                                            |
| Fresh target is not empty and `--force` is absent                                                                                                                                                                                                                                                                                                                                                      | 1    | Refuses; pass `--force` to overwrite, or `--adopt` to survey it.                                                                                                                                  |
| Fresh mode, writing the `.groundwork/` record fails                                                                                                                                                                                                                                                                                                                                                    | 1    | The project is already written and `git init` and `pnpm install` did not run. Re-run with `--fresh --force` plus your original `--name`, `--pack` and `--skip-install`; a plain re-run adopts it. |
| Fresh mode, `git init` fails                                                                                                                                                                                                                                                                                                                                                                           | 1    | The project is left written. Run `git init` (and `pnpm install` unless `--skip-install`) yourself.                                                                                                |
| Fresh mode, `pnpm install` fails                                                                                                                                                                                                                                                                                                                                                                       | 1    | The project is left written without dependencies. Run `pnpm install` there yourself.                                                                                                              |
| Adopt mode fails after it starts deleting the previous run's files                                                                                                                                                                                                                                                                                                                                     | 1    | The message names which of `inventory.json`, `adoption-report.md` and `adoption-decisions.json` were removed; fix the cause and re-run. A removed `adoption-decisions.json` is not recreated.     |
| `--add-pack` with `--pack`, `--adopt`, `--fresh`, `--force` or `--skip-install`, or `--reinstall` without `--add-pack`                                                                                                                                                                                                                                                                                 | 2    | Names the conflicting flags.                                                                                                                                                                      |
| `--add-pack` on a missing, empty, unrecognised or half-adopted directory                                                                                                                                                                                                                                                                                                                               | 2    | Says what to run first: bootstrap with `--pack`, or `m3l-groundwork <dir>` to adopt.                                                                                                              |
| `--add-pack` for an unknown pack, a fresh-only pack on an adopted project, an installed pack without `--reinstall`, or a pack whose required path is missing from a bootstrapped project                                                                                                                                                                                                               | 2    | Nothing is staged, for any of the named packs.                                                                                                                                                    |
| `--add-pack` fails while staging                                                                                                                                                                                                                                                                                                                                                                       | 1    | Packs staged before the failure stay staged; the message names which were staged and which were not. Re-run for the rest.                                                                         |
| `--register-pack` with `--pack`, `--add-pack`, `--reinstall`, `--adopt`, `--fresh`, `--force`, `--skip-install`, `--check-update`, `--update`, `--base-version`, `--fetch-base`, `--list-packs` or `--json`                                                                                                                                                                                            | 2    | Names the conflicting flags.                                                                                                                                                                      |
| `--register-pack` on a missing or non-directory target, for an unknown pack, or for a pack the ledger already lists                                                                                                                                                                                                                                                                                    | 2    | Nothing is written, for any of the named packs.                                                                                                                                                   |
| `--register-pack` finds an invalid ledger; a `.groundwork`, ledger or pack file path that is a symlink, a directory or behind a symlinked directory; an unreadable pack file; or none of a pack's files                                                                                                                                                                                                | 1    | Nothing is written, for any of the named packs.                                                                                                                                                   |
| A pack's manifest fails to load                                                                                                                                                                                                                                                                                                                                                                        | 1    | A broken install, not a bad invocation.                                                                                                                                                           |
| `--check-update` with `--pack`, `--add-pack`, `--reinstall`, `--adopt`, `--fresh`, `--force`, `--skip-install` or `--list-packs`; `--base-version` or `--fetch-base` without `--check-update` or `--update`; `--verbose` without `--check-update`; `--json` without `--list-packs` or `--check-update`; a `--base-version` that is not `x.y.z`                                                         | 2    | Names the conflicting flags.                                                                                                                                                                      |
| `--check-update` on a missing or non-directory target, a half-adopted project, a project that is neither adopted nor bootstrapped, an unreadable lock or one newer than the CLI, or a base release it cannot find                                                                                                                                                                                      | 2    | Nothing is written. The message says what to do: re-run adopt, pass `--base-version`, or run a newer CLI.                                                                                         |
| `--check-update` cannot read the CLI's own template history                                                                                                                                                                                                                                                                                                                                            | 1    | A broken install, not a bad invocation.                                                                                                                                                           |
| `--update` with `--check-update`, `--pack`, `--add-pack`, `--reinstall`, `--adopt`, `--fresh`, `--force`, `--skip-install`, `--list-packs` or `--name`; `--base-version` without `--check-update` or `--update`                                                                                                                                                                                        | 2    | Names the conflicting flags.                                                                                                                                                                      |
| `--update` on a missing or non-directory target, a half-adopted project, a project that is neither adopted nor bootstrapped, an unreadable lock or one newer than the CLI, a base release it cannot find, or a `.groundwork` or `.groundwork/update` that is a symlink or not a directory                                                                                                              | 2    | Nothing is written. The message says what to do.                                                                                                                                                  |
| `--check-update --fetch-base` or `--update --fetch-base` cannot fetch the base release: `npm` is missing, the registry is unreachable, the release was never published, or its tarball is corrupt or holds an unsafe entry                                                                                                                                                                             | 2    | Nothing is written. Re-run without `--fetch-base` (files whose base is known only by hash stay for review), or pass the right `--base-version`.                                                   |
| `--update` fails while staging                                                                                                                                                                                                                                                                                                                                                                         | 1    | The previous `.groundwork/update/`, if any, is left exactly as it was; the message names the cause.                                                                                               |
| `--plugin-installed` without `--update`                                                                                                                                                                                                                                                                                                                                                                | 2    | Says to add `--update` or drop the flag.                                                                                                                                                          |
| `--record-update` with any other mode or pack flag; `--kept` or `--skipped` without `--record-update`                                                                                                                                                                                                                                                                                                  | 2    | Names the conflicting flags.                                                                                                                                                                      |
| `--record-update` with no staged update, a plan from another project or CLI release, a lock changed since staging (an update already recorded), a staged file whose hash no longer matches the plan, an invalid ledger, a `--kept` or `--skipped` path the files contradict, a rename whose two paths are both present or both absent, or a file recorded as applied that still holds conflict markers | 2    | Nothing is written. The message names the file or flag.                                                                                                                                           |
| `--record-update` fails while writing                                                                                                                                                                                                                                                                                                                                                                  | 1    | The message names the cause. `.groundwork/update/` is kept until the lock is written, so re-running it after fixing the cause works.                                                              |

A flag value that starts with `-` counts as missing, and `--pack`, `--add-pack`,
`--register-pack`, `--kept` and `--skipped` are the only value flags you can repeat. `--help`, `--version`, `--list-packs` and `--update` exit `0` (and `--check-update` exits `0` or `3`), but an
unrecognized or malformed flag anywhere on the command line still exits `2` first.

### Mode signals

In adopt mode the signal that chose the mode is printed as
`adopt mode: <signal>` and recorded in the report's `**Mode:**` line. The
fresh-mode signals only explain the detection: nothing prints them.

| Signal                                                 | Mode  | When                                                  |
| ------------------------------------------------------ | ----- | ----------------------------------------------------- |
| `<dir> does not exist yet`                             | Fresh | The target is missing.                                |
| `<dir> is empty`                                       | Fresh | The target is an empty directory.                     |
| `<dir> exists but has no recognizable project markers` | Fresh | None of the adopt signals below match.                |
| `found package.json`                                   | Adopt | A `package.json` is in the target.                    |
| `found a .git directory`                               | Adopt | A `.git` directory is in the target.                  |
| `found a .git file (a worktree or submodule)`          | Adopt | `.git` is a file.                                     |
| `found <name>`                                         | Adopt | A loose `.ts`, `.tsx` or `.js` file is in the target. |
| `--adopt forced`                                       | Adopt | `--adopt` was passed.                                 |
| `--fresh forced`                                       | Fresh | `--fresh` was passed.                                 |

### Report headings

`.groundwork/adoption-report.md` is written in this order. Headings are
exact strings.

| Heading                                        | Present                                                                                                                                                                                                                       |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `# Adoption report`                            | Always, followed by a `Generated ...` line and the `**Mode:**` line                                                                                                                                                           |
| `## Codebase shape`                            | Always                                                                                                                                                                                                                        |
| `## Toolchain enforcement in effect`           | Always                                                                                                                                                                                                                        |
| `## Toolchain grade`                           | Always; says there is nothing to grade when no toolchain files exist. Has `### Toolchain wiring findings` and `### Toolchain quality findings (advisory)` when there is something to grade                                    |
| `## Existing Claude Code harness`              | Always; short when there is no `.claude/` directory                                                                                                                                                                           |
| `## Harness grade`                             | Always; says there is nothing to grade when neither `.claude/` nor `CLAUDE.md` exists. Has `### Wiring findings`, `### Quality findings (advisory)` and `### Baseline harness files this project has changed` when applicable |
| `## Human-facing docs & guidelines`            | Always                                                                                                                                                                                                                        |
| `## Baseline caps after a merge (approximate)` | Always                                                                                                                                                                                                                        |
| `## Available packs`                           | Always, with one `### <pack name>` per pack when any packs exist                                                                                                                                                              |
| `## What groundwork would change`              | Always                                                                                                                                                                                                                        |
| `## Could not be determined`                   | Always                                                                                                                                                                                                                        |
| `## Next step`                                 | Always, followed by a staged-files note (when anything was staged) and a note that `.groundwork/` was not added to `.gitignore`                                                                                               |

The CLI never edits your `.gitignore`: the closing note says so and leaves
the choice to you.

## Upgrading to 2.0.0

2.0.0 moves the guard hooks and the `/customize` skill into the
[groundwork plugin](#the-groundwork-plugin), so a project no longer carries its
own copies. 1.10.0 and 1.11.0 warned about each change. No update removes a
guard until you confirm that the plugin which replaces it is installed.

1. Install the plugin, and have every contributor do the same:
   `claude plugin marketplace add monte3l/m3l-plugins`, then
   `claude plugin install groundwork@monte3l --scope project`.
2. Stage the update and confirm the plugin:
   `npx @monte3l/groundwork@latest . --update --plugin-installed`.
3. Run `/groundwork:customize update` in Claude Code to review and apply it.

| Change                                                    | What an update does                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/customize` is now `/groundwork:customize`               | With `--plugin-installed`, removes the project's own unedited copy, so the two do not sit side by side. An edited copy stays                                                                                                                                                                                                                            |
| The plugin runs the guard hooks                           | With `--plugin-installed`, removes each unedited guard hook the lock records as the baseline's, together with its entry in `.claude/settings.json`. An edited guard, a guard a pack installed, a guard one of your own scripts uses and your own hooks stay, still registered. `post-edit-verify.mjs` always stays, because the plugin does not ship it |
| `inject-decision-gate` moved to the `harness-extras` pack | Removes an unedited copy that no installed pack owns, with or without the flag. Run `--add-pack harness-extras` to keep it                                                                                                                                                                                                                              |
| `guard-readonly-bash` joined the guards                   | Nothing: the plugin runs it, and an update never adds a copy                                                                                                                                                                                                                                                                                            |
| Not a break: Node 22                                      | The `engines.node` floor stays at 22.13 until Node 22's end of life on 30 April 2027. Move to Node 24 or later before then                                                                                                                                                                                                                              |

Without `--plugin-installed`, in a script or CI job as much as in a terminal, an
update keeps every guard and the `/customize` copy and refreshes them as 1.x did.
The CLI does not check whether the plugin is installed: the flag is your word for
it. When it cannot drop the hooks' entries from `.claude/settings.json` by itself,
which is always so in an adopted project, it keeps the hooks and says which
entries to remove by hand first. It also keeps them all when it cannot read every
script in `.claude/hooks/` and `bin/`, because one of those may use a guard.

A run that has something to say about these changes ends with an
`Upgrade notes:` block on stderr, with only the lines that apply to the project.

## Versioning policy

`@monte3l/groundwork` follows [Semantic Versioning](https://semver.org/).
Until 1.0.0, breaking changes ship in a `minor` release, as SemVer allows
for major version zero -- see the changelog for
examples. From 1.0.0, the public API is:

1. **CLI flags, modes, and exit codes** -- `--help` lists every flag; exit
   `0` is success, `1` is a runtime failure, `2` is a bad invocation, `3` is
   "an update is available" from `--check-update` (see
   [Exit codes and failure behaviour](#exit-codes-and-failure-behaviour)).
   The `--json` documents of `--list-packs` and `--check-update` are covered
   too, under the `schemaVersion` rules in [Scripting](#scripting).
   The mode is announced on stdout as `adopt mode: <signal>` (adopt only)
   and in the report as `**Mode:** adopt -- <signal>`; the signals are
   listed under [Mode signals](#mode-signals).
2. **`.groundwork/inventory.json`** -- a `schemaVersion` bump that
   `/groundwork:customize` can't read is a breaking change.
3. **`.groundwork/adoption-report.md`'s section headings**, listed under
   [Report headings](#report-headings).
4. **`.groundwork/packs/` and `.groundwork/baseline/` staging layouts**, and
   pack names. Baseline files are staged as inert copies with a `.staged`
   suffix appended to each name (so no project tool discovers them), listed
   with their original path and a `sha256` in `inventory.json`'s
   `stagedBaseline`. Packs follow the same convention:
   `.groundwork/packs/<name>/pack.json.staged` and
   `.groundwork/packs/<name>/files/<path>.staged`, listed with their original
   path and a `sha256` in `inventory.json`'s `stagedPacks`. All packs are
   staged together: written to a temp sibling directory and swapped in by
   rename, never half-written.
5. **`.groundwork/groundwork.lock.json` and the `.groundwork/base/` layout**
   written at bootstrap: the lock's `schemaVersion` (a bump that changes a
   field's meaning is breaking), its field names, and the `<path>.base` naming
   of the pristine snapshots. The CLI's adopt mode never writes, rewrites or
   deletes them.
6. **The `engines.node` floor** -- narrowing it is breaking; widening it
   isn't.
7. **`/groundwork:customize`'s invocation name**, and the promise that it reads every
   inventory `schemaVersion` the CLI has ever emitted since 1.0.

**Not covered by this policy:** the **contents** of the baseline the CLI
emits (`templates/core/`, `templates/packs/`). What a fresh bootstrap
writes into your project follows current upstream TypeScript and Anthropic
guidance and can change in a minor release -- that's the whole point of
`/groundwork:customize`'s live guidance sweep. Also not covered: internal modules
(anything under `packages/*/src/` not listed above) and the exact prose of
`adoption-report.md`'s body.

**Deprecation:** anything on this list gets at least one minor release with
a visible warning before it's removed in a major release.

## License

[MIT](https://github.com/monte3l/m3l-groundwork/blob/main/LICENSE). The license covers the bootstrapper itself, not what it
writes: the code the CLI emits into your project is yours to use and
relicense as you see fit.
