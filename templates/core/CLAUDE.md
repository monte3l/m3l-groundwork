# CLAUDE.md

This file provides guidance to Claude Code when working in this repository.

## What this is

**__PROJECT_NAME__** — a TypeScript project bootstrapped by
[m3l-groundwork](https://github.com/monte3l/m3l-groundwork). This baseline
is deliberately generic: it holds for any TypeScript project regardless of
domain. Run `/customize` to tailor it to what you're actually building.

## Tech Stack

TypeScript, `strict: true`, ESM only (`"type": "module"`), compiled with
`tsc` — no bundler by default. Package manager: `pnpm`. Node 22.13+ only
(`.node-version` is the authority; `check:node-version` gates drift).

## Commands

Run any task with `pnpm <script>`.

| Script                         | What it does                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build`                   | `tsc -b tsconfig.build.json` — emits `dist/`                                                                                    |
| `pnpm typecheck`               | `tsc -b --force` over the tooling project (src + tests)                                                                         |
| `pnpm lint`                    | ESLint over the whole repo                                                                                                      |
| `pnpm format` / `format:check` | Prettier write / check                                                                                                          |
| `pnpm test` / `test:coverage`  | Vitest, with or without the coverage gate                                                                                       |
| `pnpm knip`                    | Unused-dependency / unused-export hygiene; `knip.json` ignores two `@commitlint/*` packages knip cannot see                     |
| `pnpm check:exports`           | publint + are-the-types-wrong against a packed tarball                                                                          |
| `pnpm check:node-version`      | `.node-version` is authoritative; forbids a hardcoded pin in CI                                                                 |
| `pnpm verify`                  | Every gate above plus the `harness`/`toolchain` graders, in `verify-steps.mjs` order; CI runs them as five parallel group lanes |
| `pnpm prepare`                 | Installs the lefthook git hooks                                                                                                 |

Run `pnpm verify` before considering any task done — it reproduces CI
locally.

## Git Workflow

**Conventional Commits (required)**, enforced by the `commit-msg` hook
(`bin/lint-commit.mjs`, run after `bin/strip-claude-trailers.mjs` removes
harness-injected `Claude-*` trailers). Add a `Co-Authored-By:` trailer when Claude
authored or substantially assisted a commit — see `.claude/skills/writing-commits/`.

Branch off `main` as `feat/<slug>` / `fix/<slug>`, never work directly on
`main` — `guard-branch-isolation.mjs` blocks `src/**`/`tests/**` writes
while `HEAD` is `main`. Land any `src/`/`tests/` change via PR. Run
`.claude/skills/starting-work/` before beginning change-work if you haven't
already settled the branch and PR decision.

Never `git push --force` a shared branch.

## Architecture & Decisions

`src/index.ts` is the current public entry point (see the `exports` map in
`package.json`). By convention, anything under `src/internal/` (if you create
it) is private and is not re-exported from the entry point; no lint rule
enforces this, so review for it.

## Agent Operating Model

**Hub-and-spoke**: the hub plans and dispatches to spokes, and never writes
`src/`/test code itself (`.claude/hooks/guard-hub-src-writes.mjs` blocks it).
`disallowedTools: Agent` on every spoke stops a spoke from starting agents of
its own. For a piece of work with a clear contract:

1. `test-author` writes failing tests from the contract (RED phase), and
   confirms they fail for the right reason.
2. `code-implementer` makes them pass with the minimal correct
   implementation, then refactors while green (GREEN phase).
3. Read-only review spokes (`code-reviewer` always; `silent-failure-hunter`
   when the diff has error-handling paths) run in parallel over the diff.
   Must-fix findings route back to `code-implementer`, and the loop repeats
   until clean.

When you dispatch or resume a spoke:

- Split the work before you dispatch it. Give each spoke an explicit file
  list and a size budget, group a fix round by file rather than by finding,
  and give a reviewer 2 to 5 files. Resolve the facts a spoke would otherwise
  search for, because discovery, not writing, uses up its turns.
- Give each writer spoke a journal path, and check its work on disk
  (`git status`, `git diff`, the gates) before you trust its report, because a
  truncated or confident report can still be wrong.
- Resume a truncated spoke with a follow-up message to the same agent, not a
  fresh dispatch, which starts from nothing.

**The guards raise the bar; they are not a proof.** They run only where
Claude Code loads this project's `.claude/settings.json` hooks; a project's
cloud threads and a cloud session with several repositories skip them
([settings in cloud sessions](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions)),
so there hub-and-spoke is a rule with no guard. The hook screens `Bash`
only for visible writes into `src/`/`tests/`, and an indirect write (a script,
`eval`, a formatter, `git rm`) gets past it. A managed deployment or an
installed mod can disable the guards without a trace: on a machine you don't
control, check `/status` ("Setting sources") and `/plugin`. A call counts as a
writer spoke only with both `agent_type` and `agent_id`, and not when the
`agent_id` has an agent-teams teammate's shape (`a<agent_type>-...`), so a fork
subagent and every teammate are treated as the hub. To override deliberately,
run the command yourself with the `!` prefix at the Claude Code prompt, or edit
the hook's registration in `.claude/settings.json`.

Six guards (`guard-secret-writes`, `guard-hub-src-writes`,
`guard-branch-isolation`, `guard-protected-paths`, `guard-git-push-signed`,
`guard-double-background`) carry `"onFailure": "block"` (Claude Code 2.1.295 or
later), so a hook that fails blocks the call, and a missing `node` blocks every
`Bash` call until fixed. `guard-git-push-signed` needs `bin/lib/signed-range.mjs`
beside it: refresh the two files together. The other guards import their
helpers from `.claude/hooks/lib/`, so copy that folder with them. A copy of a
guard that runs from a Claude Code plugin does nothing in a repository with no
`.groundwork/groundwork.lock.json`, or where `.claude/settings.json` registers
the project's own copy of the same hook. A plugin's copy checks a write
against the repository of the file it targets, so a session started in another
folder still guards this one. `permissions.deny` blocks
reading secrets and editing lock files and `.git/`, but not `grep -r` or a
script that opens the file itself. A session in auto, `acceptEdits` or
`bypassPermissions` mode overrides a spoke's `permissionMode`, so the hooks,
not `permissionMode`, bound a spoke.

## Security

Never log secrets, tokens, or caller data. Validate external input at the
public API boundary. `.claude/hooks/guard-secret-writes.mjs` blocks writing
a real secret to disk at edit time; keep it that way rather than relying on
CI to catch it after the fact.

The guard also checks every `Bash` command, and blocks one it cannot read
completely even when it holds no secret. The message says which of the two it
was. Expect it on these ordinary commands, and use the other form:

| Blocked                                                                       | Use instead                                                          |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `source venv/bin/activate`, `eval`, `bash -c`                                 | The tool by its path (`venv/bin/python run.py`), or a script file    |
| `cp src/*.json dist/`, or a redirect to `"$OUT"`                              | Literal paths (`cp src/a.json src/b.json dist/`)                     |
| `cp .env.example .env`, or any other write to a dotenv file                   | Ask the user to run it with the `!` prefix                           |
| `sed -i 's/a\/b/c/' x.ts`, or another backslash beside a redirect, `cp` or `sed`   | The Edit tool, or a delimiter that needs no escape (`'s#a/b#c#'`) |
| A heredoc whose text has a `>` or a word such as `install`, as in a long message | A temporary file from the Write tool, then `git commit -F <file>`         |

## Definition of Done

`pnpm verify` passes; a public API change carries a Conventional Commit with
the correct semver impact; new/changed exports have TSDoc and tests. If you
touched the harness itself (hooks, agents, skills, rules, `settings.json`),
`pnpm verify`'s `harness` step (`bin/check-harness.mjs`) must stay green: it
fails on broken wiring and only warns on quality.
The `toolchain` step (`bin/check-toolchain.mjs`) must stay green too when you
touch the TypeScript toolchain (`tsconfig*.json`, `eslint.config.js`,
`vitest.config.ts`, `bin/lib/verify-steps.mjs`, the toolchain pins in
`package.json`): it fails on wiring `tsc` and ESLint do not catch and only warns
on quality. Never silence it by deleting the check or lowering a threshold --
fix the config it points at.

## Forbidden Patterns

**Enforced at write time by hooks:** `any` implied by CommonJS constructs
(`require`, `module.exports`, `__dirname`, `__filename`), a missing `.js`
extension on a relative import, a hand-edit to `dist/` or `coverage/`, a
write to `src/`/`tests/` while on `main`, a real secret written to disk,
an unsigned `git push` when `commit.gpgsign` is on, and a `run_in_background`
Bash call stacked with a shell-level detach construct. The CommonJS and `.js`
extension guards are best effort: they fail open if they crash, so a broken
style guard never blocks an edit, and lint catches what they miss.

**No automated guard — need conscious care:** no `any` in the public API;
never swallow an error silently; no top-level side effects; never
`git push --force`.

## Freshness

This baseline is frozen at the moment `m3l-groundwork` last emitted it. Run
`/customize`'s guidance pass — or `.claude/skills/typescript-guidance/` /
`.claude/skills/harness-guidance/` directly in refresh mode — periodically
to sweep the toolchain and harness against current upstream guidance; its
`gaps` mode recommends tooling the project doesn't have yet. See
`docs/research/typescript-refresh.md` and `docs/research/harness-refresh.md`
for the living trackers.
