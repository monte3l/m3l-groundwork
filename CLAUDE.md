# CLAUDE.md

<!-- The sections follow blueprint/claude-md-reference.md in monte3l/.github, which says when each
one earns its lines. Claude Code strips these comments, so they cost no context. Other files link
to the headings Repository Layout, Commands, Git Workflow, Agent Operating Model, Architecture
notes, Releases, Testing and Definition of Done, so rename one only together with its links. -->

**m3l-groundwork** is a two-phase TypeScript + Claude Code project bootstrapper.

- **Phase A** (`packages/cli`) is an offline, deterministic Node CLI. It picks its mode from the
  target directory (`mode.ts`). **Fresh mode** writes a baseline Claude Code harness and TypeScript
  toolchain into an empty directory. **Adopt mode** surveys an established project read-only, diffs
  the baseline against it, and writes only under `.groundwork/`. It never overwrites a project file.
- **Phase B** (`packages/plugin`) is the `groundwork` Claude Code plugin: the guard hooks that
  projects run, and the `/customize` skill (`/groundwork:customize` there). The skill interviews the owner (fresh) or
  reconciles the CLI's survey against the real repo (adopt), then runs a live guidance pass over
  official sources.

## Tech Stack

- TypeScript with `strict: true`, ESM only, built by `tsc` with no bundler.
- pnpm only. `.node-version` (26) is the authority for Node, and the supported floor is 22.13.
- Each package has a tooling `tsconfig.json` (src + tests, no emit) and a build-only
  `tsconfig.build.json` (src only, emits `dist/`).

## Repository Layout

Only what the tree does not show. The annotated tree is in `docs/repository-layout.md`.

- **`templates/` is what the CLI emits, not this repo's own source.** `templates/core/` is the
  baseline and `templates/packs/` holds optional bundles on top of it. A change to the root
  `eslint.config.js` affects only this repo; one to `templates/core/eslint.config.js` affects every
  project bootstrapped afterwards.
- `templates/**` ships into other people's projects, so it stays brand-neutral. This repo's own
  Markdown follows m3l-design: bold and no italics, GitHub alerts matched to severity, plain
  sentences, tables for tabular data.
- `design/source/`, `design/tokens.css` and `design/SHA256SUMS` are a vendored copy of m3l-design. Do
  not edit them by hand, because a re-sync overwrites them and the docs check compares the checksums.

## Environment setup

```bash
pnpm install --frozen-lockfile   # dependencies from the lockfile, and the lefthook git hooks
```

`.claude/settings.json` enables only `claude-plugins-official` plugins. An `m3l-*` plugin is
personal: install it for your clone with `claude plugin install <name>@monte3l --scope local`.

## Commands

| Command                                                              | What it does                                                                                                                                             | When                                                                         |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `pnpm verify`                                                        | The full check: every step in `bin/lib/verify-steps.mjs`                                                                                                 | Before a pull request. `git add` new files first: some steps read only those |
| `node bin/verify.mjs --group <format\|lint\|typecheck\|build\|test>` | One group of it. `lefthook` and the `ci.yml` lanes run the same groups; never use `--step` there                                                         | After a change that only one group covers                                    |
| `pnpm exec vitest run packages/cli/tests/mode.test.ts`               | One test file, without the coverage gate                                                                                                                 | While you work                                                               |
| `pnpm test:coverage`                                                 | Every unit and property test, with the coverage gate                                                                                                     | Part of `pnpm verify`                                                        |
| `pnpm test:e2e`                                                      | Every `*.e2e.test.ts`: slow, uses the network, not part of `pnpm verify`. `pack.e2e.test.ts` rebuilds `dist/` mid-run, so it runs alone, last            | See Definition of Done                                                       |
| `pnpm lint:fix`, `pnpm format`                                       | Fix what ESLint and Prettier can. ESLint skips `templates/**`, Prettier covers it, and a lint warning fails like an error                                | While you work                                                               |
| `pnpm check:harness`, `pnpm check:toolchain`                         | Grade `templates/core`, not this repo, with the gates it emits: structural defects fail, rubric findings warn                                            | Part of `pnpm verify`                                                        |
| `pnpm check:license-headers -- --fix`                                | Adds a missing SPDX header                                                                                                                               | After adding a file                                                          |
| `pnpm eval`                                                          | **Paid, never in `verify`.** The `claude plugin eval` suites. Needs `claude`, credentials and network                                                    | By hand, because it costs money                                              |
| `pnpm replay`                                                        | **Network, never in `verify`.** Runs a CLI tarball against pinned real projects and checks the release properties (CONTRIBUTING.md, "Real-world replay") | By hand; CI runs it in the merge queue                                       |

`package.json` has the other scripts, most of them single steps of `pnpm verify`.

## Conventions

- No `any` in a public API. Lint catches only an explicit one.
- Never swallow an error silently.
- A module has no top-level side effects.
- A relative import carries its `.js` extension, and nothing uses CommonJS. Hooks refuse both
  from the Write and Edit tools, on a best-effort basis: the two style guards fail open if they
  crash, so a broken guard never blocks an edit, and lint catches what they miss.
- Do not edit `dist/` or `coverage/` by hand, because the build overwrites them. A hook refuses it.

## Agent Operating Model

This repo runs on `templates/core`'s own harness, installed by adopting itself
(`docs/known-gaps.md`).

**Hub-and-spoke is mandatory and hook-enforced, deliberately, with no project-level opt-out.** The
hub plans and dispatches to spokes, and never writes `packages/*/src/` or `packages/*/tests/` itself
(`guard-hub-src-writes.mjs`). The guard runs only where Claude Code loads this repo's
`.claude/settings.json` hooks: a local session started in this folder, or a cloud session with only
this repository. A project's cloud threads and a cloud session with several repositories skip them
([settings in cloud sessions](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions)),
so there hub-and-spoke is a rule with no guard. For work with a clear contract:

1. `test-author` writes failing tests (RED).
2. `code-implementer` makes them pass and refactors while green (GREEN).
3. Read-only reviewers run in parallel: `code-reviewer` always, `silent-failure-hunter` on
   error-handling paths, `baseline-impact-reviewer` on `templates/core/` or `templates/packs/`.
   Must-fix findings loop back until clean.

When you dispatch or resume a spoke:

- Split the work before you dispatch it. Give each spoke an explicit file list and a size budget,
  group a fix round by file rather than by finding, and give a reviewer 2 to 5 files. Resolve the
  facts a spoke would otherwise search for, because discovery, not writing, uses up its turns.
- Give each writer spoke a journal path, and check its work on disk (`git status`, `git diff`, the
  gates) before you trust its report, because a truncated or confident report can still be wrong.
- Resume a truncated spoke with a follow-up message to the same agent, not a fresh dispatch, which
  starts from nothing.

The full dispatch record is in `.claude/rules/agent-dispatch.md`, and what each guard blocks and
what gets around it is in `.claude/rules/hub-and-spoke.md`.

## Architecture notes

Decisions to keep. The path-scoped rules hold the full record of each.

- **`packages/cli` takes no runtime dependency** and makes no network call beyond the package install
  that ends fresh mode and the opt-in `--fetch-base`. This is a hard constraint: if a change seems to
  need a dependency, stop and reconsider.
- **Token substitution is a plain string replace** (`packages/cli/src/tokens.ts`), not a template
  engine.
- **Adopt mode stages everything inert under `.groundwork/`** and writes `inventory.json` last, so a
  `.groundwork/` without one marks an interrupted run (`.claude/rules/adopt-mode.md`).
- **A pack never edits YAML or JavaScript, and cannot ship a rule file.** The wiring contract is
  `templates/packs/README.md`.
- **The baseline has caps:** at most 5 agents, 8 skills, 10 hooks, 3 workflows and 12 scripts. Adding
  one means removing or merging one first (`packages/cli/src/caps.ts`).
- **The harness and toolchain graders are two implementations that must not drift:**
  `packages/cli/src/{harness,toolchain}/` and `templates/core/bin/lib/`. Change both in one commit.

What is deliberately out of scope, and the GitHub settings that live outside the repo, are in
`docs/known-gaps.md`.

## Testing

- Vitest, with a per-file v8 coverage gate: 90% of statements and lines, 80% of branches and
  functions. A file below it fails even when the total looks fine.
- Property tests (`*.property.test.ts`, with `fast-check`) run in `pnpm test`.
- New behaviour has a test, and a bug fix has one that fails without the fix.
- The sandbox rules in `.claude/rules/sandbox-tests.md` apply. The template sync keeps that file
  current, so change it in `monte3l/.github`, not here.

## Git Workflow

- **Work in a worktree off a freshly fetched `origin/main`**, on a `feat/<slug>` or `fix/<slug>`
  branch. `guard-shared-checkout.mjs` blocks edits, `git commit` and new branches in the main
  checkout, and `guard-branch-isolation.mjs` blocks `packages/*/{src,tests}/` writes on `main`.
- **Commit with `git commit -s`, signed (GPG or SSH), as a Conventional Commit**, with a
  `Co-Authored-By:` trailer when Claude wrote or substantially assisted it. If signing fails, fix the
  missing `user.signingkey`. Do not set `commit.gpgsign=false`, because `main` rejects the commit, and
  a hook refuses an unsigned `git push` while signing is on.
- **Every change lands through a pull request** with one approval, resolved threads and green
  `verify`, `Dependency Review`, `Secret scan`, `DCO sign-off`, `Commit lint` and `Replay` checks.
  `CodeQL` gates through code-scanning merge protection.
- The merge queue squashes each pull request and tests it on top of `main`. The branch need not be
  up to date, and the title becomes the commit release-please reads.
- Never `git push --force`. The ruleset blocks it only on `main`.

The full policy and its reasons are in `.claude/rules/git-workflow.md`.

## Releases

- **The commit type is the release:** `feat` is a minor, `fix` a patch and `!` a major. `docs`,
  `chore`, `ci`, `test` and `refactor` release nothing. There is no changeset.
- Only `@monte3l/groundwork` (`packages/cli`) ships to npm. `@monte3l/groundwork-plugin` is `private`
  and ships only through the `monte3l/m3l-plugins` marketplace.
- **Do not rename or move `release.yml`**, because npm's trusted publisher is bound to that name.
- A publish is staged: `npm stage approve` is a separate step that needs a person's live 2FA code.

The pipeline is in `.claude/rules/releases.md`.

## Security

- Never write a secret, a token or a key into a file, a log or a test fixture.
  `guard-secret-writes.mjs` refuses the ones it recognises.
- The guards are local, best-effort checks and not a security boundary. The `main` ruleset, the
  secret scan and the DCO check are what hold.

## Definition of Done

- `pnpm verify` passes. If a check cannot run, say which one and why.
- `pnpm test:e2e` passes too if the change touched `packages/cli/src/`, `templates/core/` or the
  `/customize` skill. Run it before you push: the pre-push hook does not, and CI does.
- A change to what the CLI's tarball ships, or to how it finds its data, is proved by
  `pack.e2e.test.ts`, not by running the CLI from the checkout.
- A change to this repo's own `.claude/` is graded with `/grade-own-harness`. Structural failures
  gate, rubric findings only warn.
- A new tracked file outside `templates/**` has an SPDX header (`.ts`, `.mjs`, `.js`, `.sh`, `.yml`,
  `.yaml`) or a `REUSE.toml` glob (anything else).

## Gotchas

<!-- Add a line here each time Claude gets something wrong twice: what it did, what is true.
Remove it when it is fixed. -->

- A hook blocks `run_in_background: true` combined with a shell-level detach (`nohup`, `disown` or a
  trailing `&`) in one Bash call. Use only the first.
- Run `gh` as its own Bash call and filter with `--jq`. Beside another command it stays in the
  sandbox, where its TLS check fails on macOS.
- `guard-secret-writes.mjs` also blocks a Bash command it cannot read completely, such as one with an
  unclosed quote or a variable in a write target. Split it into plain steps with literal paths.
