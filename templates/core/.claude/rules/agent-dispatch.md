---
paths:
  - ".claude/skills/**"
  - ".claude/agents/**"
---

# Subagent dispatch rules (hub-and-spoke TDD loop, truncation prevention & recovery)

> The full record behind dispatching and resuming a spoke. No path-glob
> covers "dispatching a subagent," so CLAUDE.md's Agent Operating Model
> section carries the short form that every session loads, and this file
> loads when you edit the skills or agents it governs.

## The loop

Hub-and-spoke: the hub plans and dispatches, and never writes `src/`/test
code itself; `guard-hub-src-writes.mjs` blocks it where the project's hooks
load (see "Guard limits" below). For a piece of work with a clear contract (a
documented behavior, an interface to satisfy):

1. `test-author` writes failing tests from the contract (RED) and confirms
   they fail for the right reason.
2. `code-implementer` makes them pass with the minimal correct implementation,
   then refactors while green (GREEN).
3. Read-only reviewers (`code-reviewer` always; `silent-failure-hunter` when
   the change has try/catch, async/await, or retry/poll logic) run in
   parallel over the diff. Must-fix findings route back to
   `code-implementer` and the loop repeats until clean.

**Spokes do not nest, and their `permissionMode` is not a safety property.**
Claude Code lets a subagent spawn its own, three layers deep by default
(`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`); every spoke here sets
`disallowedTools: Agent`, which is what keeps the roster flat. A session in
auto, `acceptEdits` or `bypassPermissions` mode overrides a spoke's
`permissionMode`; the field takes effect only when the main session is in
`default` or `dontAsk`, and in `plan` the spoke stays in plan mode, so
`acceptEdits` on the writer spokes is often inert. The PreToolUse
guards bound a spoke, not `permissionMode`. Source:
[sub-agents](https://code.claude.com/docs/en/sub-agents).

## Guard limits and overrides (detail)

Sources: [hooks](https://code.claude.com/docs/en/hooks),
[hooks guide](https://code.claude.com/docs/en/hooks-guide),
[managed settings](https://code.claude.com/docs/en/managed-settings),
[mods events](https://code.claude.com/docs/en/plugins/mods/events),
[permissions](https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods),
[sub-agents](https://code.claude.com/docs/en/sub-agents) and
[agent teams](https://code.claude.com/docs/en/agent-teams).

- **The guards run only where the project's hooks load.** That is a local
  session started in the project folder, or a cloud session with only this
  repository. A project's cloud threads and a cloud session with several
  repositories skip `.claude/settings.json` hooks
  ([settings in cloud sessions](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions)),
  so there hub-and-spoke is a rule with no guard. A plugin's copy of a
  guard runs wherever the plugin is enabled
  ([hook locations](https://code.claude.com/docs/en/hooks#hook-locations)).
- **The `Bash` screen is conservative.** A Monitor command reaches the hook as
  `Bash` (probed on Claude Code 2.1.318). `guard-hub-src-writes.mjs` blocks
  redirects, `tee`, `sed -i`, `cp`/`mv` into a guarded path, an interpreter
  snippet that writes there, and a copy, move or removal of a parent
  (`rsync -a /tmp/x/ ./`, `rm -rf .`). It cannot see an interpreter running a
  script from a project file, an `eval`, a computed path, a parent of the
  project root (`rm -rf ..`), a workspace container below the project root, a
  build step, a formatter or fixer (`prettier --write`, `eslint --fix`),
  `git rm`/`git mv`, `find -exec`, `xargs` with a computed operand,
  `tar`/`curl -o`, or a very long interpreter call (allowed with a stderr
  note).
- **Managed settings outrank every project file.** A `managed-settings.json`
  file, an MDM policy or a console-managed policy has no project-level
  override, and `allowManagedHooksOnly` and `allowManagedPermissionRulesOnly`
  mean only managed hooks run and only managed permission rules apply. The
  file lives outside any working tree, so nothing here can detect it. On a
  machine you don't control, run `/status` and read its "Setting sources"
  line: if `guard-hub-src-writes.mjs` and `guard-branch-isolation.mjs` aren't
  running, treat hub-and-spoke as an unenforced checklist.
- **An installed mod sits below managed settings and above project hooks.**
  Project `PreToolUse` hooks run only after the last mod calls `next`, so a mod
  that answers `tool.call` without it stops them running. A mod's `tool.check`
  answers after the hooks: with managed settings or a Team or Enterprise
  `/login` a call a `PreToolUse` hook blocked stays blocked, and with neither
  the mod can approve it. Check `/plugin` alongside `/status`.
- **Who counts as a writer.** The guard needs a writer-spoke `agent_type` and a
  non-empty `agent_id` that does not have the teammate shape
  `a<agent_type>-...`. As observed on Claude Code 2.1.346 (the docs don't
  say), a fork subagent (on by default in every surface since 2.1.302)
  reports `agent_type: "fork"`, so it is treated as the hub. An in-process
  agent-teams teammate reports its own name as `agent_type`, not its agent
  definition, and an `agent_id` of the form `a<name>-<hex>`, so every teammate
  is treated as the hub, including one named after a writer spoke. The id
  format is undocumented and could change. At the depth limit a fork's `Agent`
  tool returns an error. A split-pane teammate does not get `disallowedTools` (only an in-process one does), so every spoke's
  `tools` list also omits `Agent`.
- **What `onFailure: "block"` covers.** A failure is a hook that cannot start,
  times out, exits with any code other than 0 or 2, or prints invalid JSON. It
  has no effect on `Stop`, `SubagentStop`, `TaskCompleted`, `TeammateIdle` or
  async hooks. A deliberate `exit 0` is not a failure, so
  `guard-secret-writes`, `guard-git-push-signed` and `guard-double-background`
  exit 2 themselves on a payload that is not a JSON object; the two style
  guards (`guard-js-extension`, `guard-no-commonjs`) stay fail-open and handle
  bad input by exiting 0. Because `guard-hub-src-writes`,
  `guard-git-push-signed`, `guard-double-background` and `guard-secret-writes`
  are also on `Bash`, a missing `node` blocks every `Bash` call until fixed
  (run the command with the `!` prefix to get past it). The push guard keeps one exception: when it
  cannot work out the outgoing range it lets the push go, because the remote's
  signed-commit rule is the authoritative layer. It runs git only in the
  project's own repository, its worktrees and `CLAUDE_PROJECT_DIR`, so a push
  aimed at another repository goes unvetted. It and `bin/lib/signed-range.mjs`
  are one unit: with the helper missing or older, a command that looks like a
  `git push` is blocked and every other command passes. These guards are
  local, best-effort checks and not a security boundary: they do not see a
  command built at run time (a variable), what a script run by its path does,
  or a secret split over several lines. The remote's signed-commit rule, secret
  scanning and the DCO check are what hold.
- **What `guard-secret-writes` blocks in `Bash`.** It checks every command,
  looks for a secret in it as written and as the shell joins it once the quotes
  are removed, and blocks when in doubt. Its message says "holds a secret" only when it found one; otherwise
  it says that it cannot rule one out. These ordinary commands are blocked:
  - `source venv/bin/activate`, `. file`, `eval` and `bash -c`, because they
    run text the guard does not read. Call the tool by its path
    (`venv/bin/python run.py`) or put the steps in a script file.
  - A write whose target is a glob or a bare variable (`cp src/*.json dist/`,
    a redirect to `"$OUT"`). Name the files. `"$OUT/a.json"` is accepted.
  - Any write beside a dotenv name, `cp .env.example .env` included. Ask the
    user to run it with the `!` prefix.
  - A backslash, `$'..'` or an unclosed quote beside a redirect or a writing
    command's name (`sed -i 's/a\/b/c/' x.ts`). Use the Edit tool, or a form
    with no escape (`sed -i 's|a/b|c|' x.ts`, `grep -E 'a|b'`).
  - A heredoc in a command with a `>` (an arrow such as `->` counts) or a word
    such as `install`, `cp` or `touch`, even in the text of a commit message.
    Write the text to a temporary file with the Write tool and pass the file
    (`git commit -F <file>`).

  Give these forms to a spoke that will run such a command, because a spoke that
  meets the block uses up its turns on it.

- **What `permissions.deny` covers.** It blocks reading `.env`, `.env.*`,
  `secrets/`, `credentials.json` and `secrets.yaml` (which also covers `cat`,
  `head` and `tail` on them in `Bash`) and editing `pnpm-lock.yaml`,
  `package-lock.json`, `yarn.lock` and the repository's `.git/` directory. It
  does not cover `grep -r`, a script that opens the file itself, a subprocess
  such as `pnpm install` rewriting the lock file, or a linked worktree, where
  `.git` is a file.
- **Overriding the guard deliberately.** Run the command yourself with the `!`
  prefix at the Claude Code prompt, or edit the hook's registration in
  `.claude/settings.json`. Hub-and-spoke is a convention backed by a guard that
  raises the bar, not a proof.

## Dispatch sizing

- **Decompose before you dispatch.** Scale the dispatch to task complexity —
  a module spanning many files gets split into bounded sub-dispatches up
  front, not handed to one spoke as an indivisible turn. A single-file test
  suite over ~40 tests, or a fix round over ~5 findings, splits into
  checkpointed batches the same way. Hand a spoke an explicit file list
  **and** a byte/file-count budget, measured before dispatch; a spoke told
  the ceiling shrinks the file instead of ratcheting the baseline.
- **Size a FIX round by file, not by finding count.** Regroup findings by
  file — one spoke per file (or tight file group), every finding for that
  file in one prompt — so each spoke loads one file's context. This also
  removes write conflicts, so spokes can run concurrently.
- **Bound review-spoke INPUT scope too, not just output.** Give each review
  spoke a tight per-spoke file list (2–5 files) and split a review dispatch
  by concern once the diff exceeds ~3–4 files or a few hundred lines. Every
  review-spoke prompt also carries a **converge and report** instruction —
  stop once its checklist is answered rather than re-verifying indefinitely.
- **Pre-resolve the facts a writer would otherwise discover, not just its
  output scope.** Discovery, not writing, is what exhausts a turn budget.
  Resolve the exact fixture contents, a collaborator's return shape, and the
  precise `file:line` anchors yourself before dispatch, so the spoke's first
  tool call is a write, not a search.
- **Two independent review lenses landing on the same line is signal, not
  redundancy.** Treat a convergent finding as confirmed and fix it — never
  discount the second report as a duplicate of the first.
- **Re-review every substantive fix round, bounded.** Must-fix fixes are new
  writer code with no reviewer between them and the commit. Dispatch a
  focused confirmation pass — the reviewer(s) whose findings drove the fixes,
  scoped to the changed files only — before declaring the review loop
  closed.
- **Don't raise the turn-limit as the fix.** More context/turns is not free
  — accuracy degrades as token count grows. Scoping, journaling, and pacing
  are the preferred levers.

## Journaling & recovery

- **Hand writer spokes (`test-author`, `code-implementer`) an explicit
  journal path** in the dispatch prompt.
- **Never trust a "final" report at face value.** A mid-thought fragment is
  the signature of a truncated turn, not a benign quirk — verify on-disk
  state yourself (the spoke's journal, `git status`/`git diff`, re-run
  typecheck/lint/test/coverage) before deciding what's actually done.
- **A spoke's scratchpad journal doesn't survive a session-level restart,
  but its git-worktree edits do.** After a harness/process restart
  mid-dispatch, check `git status`/`git diff` **in the worktree the spoke
  ran in**, not this repo's own root — the edits may already be there even
  with no journal left to read.
- **A coherent-looking report can still be wrong — a separate failure mode
  from truncation.** Re-verify a fix round's completion (re-read the diff,
  re-run the gates) regardless of how confident the report reads.
- **Resume the SAME spoke via a follow-up message**, never a fresh
  dispatch — a fresh agent has no memory of the prior exploration and
  restarts the whole budget from zero. Hand it a punch-list, not a recap.
- **Verification can conclude "no resume needed."** A truncated return whose
  artifacts are already on disk (files written, gates green when you run
  them yourself) needs no resume at all — re-running the verification
  battery from the hub is cheaper. Reserve resumes for truncations where the
  work itself is genuinely unfinished.

## Boundaries

- **Review spokes return a bounded digest**, not an open-ended report — the
  full report travels back inline in the response, capped at roughly 8,000
  characters (~2,000 tokens). No review spoke writes a scratchpad file.
- **Do not assume plan mode makes a dispatched subagent read-only.** The
  [subagent docs](https://code.claude.com/docs/en/sub-agents) say that when the
  main session is in plan mode, a subagent stays in plan mode whatever
  `permissionMode` it sets. A live probe on Claude Code 2.1.296 (2026-10-11)
  contradicted that: it dispatched `test-author` and a `general-purpose` agent
  from a session in plan mode, each told to write one file outside the repo,
  and both writes succeeded. The probe has not been re-run on a newer version,
  so treat the docs and the probe as unreconciled. The main session itself may
  still decline to dispatch a writer in plan mode. If a design depends on a
  subagent writing or not writing a file, verify with `git status`/`ls` after
  the dispatch rather than trusting the return value's success claim.
- **A `SubagentStop`/`PreToolUse` hook flagging a dispatch is a prompt to
  verify, not a replacement for verifying.** Treat its stderr reminder as a
  signal to check state yourself.
- **A hook that visibly fails to fire may be an Enterprise-managed override,
  not a bug in the hook.** If `guard-hub-src-writes.mjs`/
  `guard-branch-isolation.mjs` let a top-level `src/`/`tests/` write through
  unblocked, check `/status`'s "Setting sources" line for a managed source
  before debugging the hook script itself -- a managed `allowManagedHooksOnly`
  policy (see "Managed settings outrank every project file" above) means only managed hooks
  run, with no repo-visible signal that it's active.
- **A templated dispatch prompt needs a per-target assumption check, not
  just a per-target file-list check.** Verify the template's implicit
  assumptions against each target's own docs/tests before dispatch, not
  just the file scope — a defect here can be semantically wrong but
  syntactically valid, passing typecheck/lint/build clean.
- **Make barrel/index wiring its own numbered, separately-verified step in
  any multi-file dispatch.** It's the step most often left for last, so it's
  the step truncation most often lands on — a missing re-export line passes
  the suite green while nothing in the new module is actually reachable.

## Before wiring a new hook or workflow script

- **Run it against known-good input before wiring it, not only against the
  failure cases it was built from.** An advisory hook that fires on every
  event of a type must be proven **quiet** on that type's normal output; one
  that cries wolf trains the reader to ignore it, which is worse than not
  shipping it.
- **A live end-to-end run on a small real input is the acceptance test for a
  script — static gates and review passes cannot see runtime behavior.**
  Review reads a hook or workflow script; nothing else runs it.
