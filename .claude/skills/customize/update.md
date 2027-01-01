# Update: the scoped `/customize update` procedure

> The whole procedure for `/customize update`, which `SKILL.md`'s router sends here. Read this whole file before acting, and re-read it after a compaction: a compacted session keeps only the start of `SKILL.md`.

Skill version: 1.11.2 <!-- x-release-please-version -->

`m3l-groundwork <dir> --update` staged an update of the project's baseline
into `.groundwork/update/` and changed nothing else: theirs (the new
release's version of a file) under `files/<path>.staged`, a clean or
conflicted merge under `merged/<path>.staged`, an old base recovered from
the template history under `base/<path>.staged`, each ledger pack's current
manifest under `packs/<name>/pack.json.staged`, the CLI's `/customize`
payload under `customize/<name>.staged`, the proposed lock `lock-next.json`
and, last, `plan.json`. This procedure applies that staging, and nothing
else. There is no interview: it skips the interview, the Step 0 reconcile,
Round 2 and Step 7's report entirely, and it never writes
`adoption-decisions.json` or `customization-report.md`.

`plan.files` holds one entry per file: its `path`, `source` (`core`,
`skill` or `pack:<name>`), `action`, `default` (`apply`, `ask` or `skip`),
`reason`, the three sides' hashes (`baseSha256`, `oursSha256`,
`theirsSha256`; a rename's `theirsSha256` is groundwork's file at
`renamedTo`), `renamedTo` for a rename, `keyDiffs` for a JSON merge,
`conflicts` for a text conflict, and `staged` (`theirs`, `merged`, `base`:
paths relative to `.groundwork/update/`). The actions: `take`, `add`,
`merge`, `delete` and `rename` change a file; `conflict` and `review` need
the owner; `current`, `keep` and `skip` leave it alone.

`plan.plugin` says what the update does with the copies the groundwork plugin
replaces, the guard hooks and this skill's own project copy: `confirmed` is
whether `--update` ran with `--plugin-installed`, `removes` lists the hook files
the update deletes (`hooks`) and whether it deletes the project's `/customize`
copy (`skill`), and `keeps` lists what stays, each with its reason. A plan from
a 1.x CLI has no `plugin` field: then skip every step below that reads it.

1. **Locate the plan.** Require `.groundwork/update/plan.json`. When it is
   missing, tell the user to run `npx @monte3l/groundwork . --update` first,
   and stop.
2. **Gate before reading anything else.** Check `schemaVersion` first: this
   skill understands schemaVersion 1. If it is higher, the CLI that wrote it
   is newer than this plugin, so stop, change nothing and tell the user to
   update the plugin and run `/customize update` again. The plan's `kind`
   must be `m3l-groundwork/update-plan`; any other value, or a `plan.json`
   that is not valid JSON, stops the same way. Compare the Skill version line
   above with the plan's `cliVersion`: if the plan's `cliVersion` is newer
   than this skill, refuse and stop, telling the user to update the plugin
   (or to replace `.claude/skills/customize/` with the copy staged in
   `.groundwork/update/customize/`, dropping the `.staged` suffix, with the
   Write tool and not a shell copy: step 8 says why) and run
   `/customize update` again. Then validate what the record step will
   rewrite, before asking anything: `.groundwork/installed-packs.json` (when
   it exists), `.groundwork/groundwork.lock.json` (when it exists) and
   `.groundwork/answers.json` (when it exists) must each be valid JSON, the
   ledger's and the lock's `schemaVersion` must be 1, and no key or ledger
   `name` may be `__proto__`, `constructor` or `prototype`. Otherwise show
   the file to the user and stop, with nothing written.
3. **Verify before trusting any staged byte.** Hash every file the plan's
   `staged.files` list names with `shasum -a 256` (or the `node -e` SHA-256
   one-liner from the reconcile step file) and compare each against its
   `sha256` there; that includes `lock-next.json`, every pack manifest and
   every `customize/` file. A mismatch or a missing file stops the run and
   changes nothing: tell the user to re-run
   `npx @monte3l/groundwork . --update`. An extra `*.staged` file that the
   list does not name stops the run the same way, wherever it sits in the
   staging directory. If there is no shell to run a command in, say the check could not
   run and stop: nothing is applied, and the staging is kept. Do not offer,
   suggest or accept continuing without the hash check. When the check
   could not run, do not state or imply that any staged file, the lock's
   hash or the working tree was checked or matches; you may relay what
   `plan.json` says, only as the plan's own statement. Never call any
   file's hashes matching; for the skill copy give only `skill.status`.
   To continue, say to run `/customize update` again with a shell:
   re-running `--update` only re-stages and applies nothing. Run the
   prototype-key check on each `packs/<name>/pack.json.staged`: if a key of
   its `wiring.settings`, `wiring.settingsTopLevel` or
   `wiring.packageScripts` is `__proto__`, `constructor` or `prototype`,
   stop and change nothing. The plan's `targetDir` must resolve to the
   current project (the same directory, not a parent, a sibling or an older
   checkout); otherwise stop. The plan's `base.lockSha256` must equal the
   SHA-256 of the current `.groundwork/groundwork.lock.json` (`null` means
   there was no lock, and there must still be none); otherwise the lock
   changed since staging, so stop and tell the user to re-run `--update`.
   Then re-hash each target path: when a file's current hash is no longer
   the entry's `oursSha256` (`null` meaning absent), the project changed it
   since staging, so promote that entry to `review` with that reason. For a
   rename, its `renamedTo` path must also still be absent, or the entry
   becomes `review` too, with that reason. Use the bytes you read here for
   the apply, never a second read.
4. **Show the plan, verbatim and without paraphrasing:** `plan.base`
   (`version`, `source`), `cliVersion`, `origin`, `summary`, every entry of
   `plan.files` whose action is not `current` (its path, action, default and
   reason, plus any `keyDiffs` and `conflicts`), `plan.packs` (each pack's
   `outdated` flag and its wiring `added`, `removed` and `changed`, with
   each removed item's `removable` flag, each changed item's `applies` flag
   and, when a flag is false, its `reason`), `plan.migrations` (each entry's
   `id`, the `since` version, and its `renames` (`from`, `to`) and
   `removedWiring` (`pack`, `item`)), `plan.skill.status`, `plan.plugin` and every
   `plan.undetermined` note. When the user needs to compare a file, read both the project file
   and the staged one.

   When `plan.plugin.confirmed` is `false` and `plan.plugin.keeps` holds a
   hook or a `skill` reason, ask one question here: "Is the groundwork plugin
   installed for everyone who works on this project?" Say why it matters: the
   update keeps the project's guard hooks until then, because without the plugin
   no guard would run. Never answer it yourself: `enabledPlugins` in
   `.claude/settings.json` only names the plugin, and running this skill as
   `/groundwork:customize` proves the install for this user alone. On yes, stop
   with nothing applied and give the user the command that stages the removal:
   `npx @monte3l/groundwork@<plan.cliVersion> . --update --plugin-installed`,
   then `/groundwork:customize update`. On no, or when the question is
   dismissed, carry on: every copy stays and is updated like any other file.
   Give the two install commands for later:
   `claude plugin marketplace add monte3l/m3l-plugins`, then
   `claude plugin install groundwork@monte3l --scope project`.

5. **Check it is safe to apply.** The project must be a git worktree:
   `git rev-parse --is-inside-work-tree` must print `true`, or stop. Run
   `git status --porcelain -z --` over the touched paths: every path an
   entry would write, delete or rename, both ends of a rename (its path and
   its `renamedTo`), each `.claude/skills/customize/<name>` payload file
   step 8 would refresh, and the wiring files a pack update edits. If it prints anything, list them and
   stop: the user commits or stashes those first. Unrelated dirty files are
   fine and do not block the update.
6. **Confirm.** Ask one bulk question first: apply the defaults (every entry
   whose `default` is `apply`), choose one by one, or skip them all. Then ask
   one `AskUserQuestion` per remaining `conflict`, `review` or `rename`
   entry, and per entry whose `default` is `ask`, with the options keep
   yours, take groundwork's, resolve with me and skip. Keep yours leaves the
   project file as it is (for a rename, moves it to `renamedTo` unchanged).
   Take groundwork's writes theirs; for a `review` entry whose
   `theirsSha256` is `null` (the release dropped the file, or moved it to a
   path the project already has, as its `reason` says), it deletes the
   file. Resolve with me merges the two with the
   user, starting from `merged/<path>.staged` when it is staged. A dismissed
   question is skip: nothing changes for that entry. Treat the entries under
   `.claude/hooks/lib/` and the `.claude/hooks/*.mjs` entries that import
   them as one set and ask once for the set: a hook updated without its
   helpers fails to load, and with `"onFailure": "block"` that blocks every
   call it guards.

   Treat `bin/install-hooks.mjs` and the `package.json` entry as one set too
   when the `package.json` to write has `node bin/install-hooks.mjs` as its
   `prepare` script and the project does not have that file. The bulk "apply
   the defaults" answer takes both. Otherwise ask once for the set, and say
   why: with the script line but not the file, `pnpm verify` and every fresh
   `pnpm install` (a new clone, CI) fail with `Cannot find module`, while an
   install in this checkout can still say "Already up to date". The options
   are take both, leave both, or take `package.json` with the project's own
   `prepare` line. That last one is a resolve with me: step 8 checks the file
   against the bytes you wrote, not against a staged hash. Never write the new
   `prepare` line while the file is missing. For a declined file pass no
   `--kept` in step 10, so that a later update offers it again. When the plan
   lists the file as `skip`, nothing is staged for it: offer only the last
   two options.

   Whatever the plan lists, when the project's `prepare` already runs
   `node bin/install-hooks.mjs` and the file is absent, say so and offer the
   repair: take the file when the plan stages it, or set `prepare` back to
   `lefthook install`.

   Ask per pack too, here
   and only here, once per item: apply its wiring `added` items; apply each
   `changed` item that `plan.packs[].wiring.changed[].applies` marks true;
   drop each removed item that `plan.packs[].wiring.removed[].removable`
   marks true, only when the user confirms that removal. An item whose flag
   is false is not offered: it stays as the project has it, and the report
   gives its `reason`.

   When `plan.plugin.removes.hooks` is not empty, those `delete` entries and
   the `.claude/settings.json` entry are one set too, asked once: settings that
   still name a deleted hook block every call that hook guarded. The bulk
   "apply the defaults" answer covers the set. When the user does not want it,
   stop with nothing applied, and have them run
   `npx @monte3l/groundwork . --update` without `--plugin-installed`: that plan
   keeps the hooks and still offers the rest. When `plan.plugin.removes.skill` is
   true, ask once for the whole `.claude/skills/customize/` set as well.

   Nothing is written to a project
   file before this. A text conflict is staged with `<<<<<<<`, `|||||||`,
   `=======` and `>>>>>>>` markers: never write a file that still contains
   conflict markers, whatever the user chose.

7. **Branch before you apply.** Create the branch
   `groundwork/update-<base>-to-<cli>` (`plan.base.version` and
   `plan.cliVersion`) with `git switch -c`, before the first apply. If the
   branch already exists, stop and ask, unless it is the current branch and
   the user confirms it holds an unfinished apply of this update (step 8):
   then continue on it.
8. **Apply.** Write every file in this step, the pack wiring included, with
   the Write or Edit tool, never with a shell command such as `cp`, `mv` or a
   redirect. Claude Code's sandbox can make `.claude/skills/`,
   `.claude/hooks/` and other configuration paths read-only for shell
   commands, while the file tools ask for permission instead. Never ask for
   a wider sandbox to get around a refusal. A delete, and the old path of a
   rename, need a shell: when the sandbox refuses one, give the user the
   exact command to run in their own terminal and wait.

   For each confirmed entry: `take`, `add` and a take
   groundwork's choice write the verified `files/<path>.staged` bytes to
   `path` (the `.staged` suffix stripped); a clean `merge` writes
   `merged/<path>.staged`; `delete` removes the file; `rename` moves the file
   to `renamedTo`, writing theirs there unless the user kept yours; a
   `review` entry whose `theirsSha256` is `null` and that the user took
   groundwork's on is deleted.

   **Removing the guard hooks has a fixed order,** when
   `plan.plugin.removes.hooks` is not empty. Write `.claude/settings.json`
   first, read it back and check that no entry names a file in that list. Only
   then delete those files, all in one command and in the order the plan lists
   them (the hooks, then the helpers they import). While the settings are not
   applied, delete none of them. If a call is still blocked by a hook whose file
   is gone, the session runs on its old settings: have the user restart Claude
   Code and carry on from the check below. The plugin's guards take over as soon
   as the project's own entries are gone. Delete the
   `.claude/skills/customize/` files the plan marks `delete` at the very end of
   this step, and only those: any other file in that directory is the project's
   own.

   Then
   update each outdated pack by reading and following
   [`pack-install.md`](pack-install.md) in full, its "Update an installed
   pack" section, with the staging root `.groundwork/update/packs/<name>/`,
   applying the wiring answers step 6 collected without asking again.
   `plan.migrations` needs nothing more: its renames are already `rename`
   entries in `plan.files`, and its `removedWiring` items are removals in
   the pack's wiring diff. Refresh `.claude/skills/customize/` last, and
   only when the project already keeps a copy there (`plan.skill.status`
   `current` or `stale`; write nothing when it is `absent` or when
   `plan.plugin.removes.skill` is true, and leave an
   `unusable` one alone and say why): write each
   `customize/<name>.staged` to `.claude/skills/customize/<name>`, touching
   the payload names only, never another file in that directory, with
   `SKILL.md` written last.

   Then check that the apply landed. Re-hash every written path and compare
   it with the SHA-256 of the bytes you meant to write (for a staged file,
   its hash in `staged.files`), read back each wiring edit, and check that
   every deleted path, and every path a rename moved away from, is absent. A
   path that fails is **not applied**: write it again with the file tools,
   unless the user declined that write. While any path is still not applied,
   do not go on to step 9 or run step 10, because recording would move the
   lock to the new release while the project holds the old file, and
   `--check-update` would then call it up to date. Keep
   `.groundwork/update/`, list each path with the error it gave, and stop. A
   refused write is never a skip, so never pass it as `--skipped`.

   To resume in the same session once the cause is fixed, write only the
   listed paths, repeat this check, then go on to step 9. In a later session
   the user's choices are gone: have the user commit what landed on the
   update branch, re-run `npx @monte3l/groundwork . --update` and then
   `/customize update`. A file that now equals groundwork's version comes
   back as `current`. A clean merge is offered again, and its default writes
   the same bytes. For a file the user merged or resolved by hand, recommend
   keep yours.

9. **Offer the setup steps, then run the gate.** Print each updated pack's
   `setupSteps` (from its `pack.json.staged`) and offer to run them; never
   run them unasked. Run the project's gate: `pnpm verify` for a project the
   CLI bootstrapped, or the project's own equivalent for an adopted one.
   Report the result honestly: a failure is reported with its output, not
   hidden or retried until it passes.
10. **Record.** Only when step 8's check found every confirmed entry and wiring
    edit applied, run the CLI's record command, the same release that staged the plan, from
    the project root:
    `npx @monte3l/groundwork@<plan.cliVersion> . --record-update`, adding
    `--kept <path>` once per entry the user chose keep yours on (for a
    rename, its `path`, not its `renamedTo`) and `--skipped <path>` once per
    entry the user skipped whose file step 3 found changed since staging.
    Pass no flag for anything else: the command reads each file's hash after
    the apply and works out whether groundwork's copy, the user's copy or a
    merge is there, and whether a file was deleted or moved. It rewrites
    `.groundwork/groundwork.lock.json` from `lock-next.json` patched with
    those outcomes, moves the base snapshot under `.groundwork/base/`
    forward, re-records the ledger entry of every outdated pack and of every
    other ledger pack whose file the update wrote, deleted or renamed
    (`via: "update"`), and deletes `.groundwork/update/`. Never write the
    lock, the ledger or `.groundwork/base/` by hand, and never delete
    `.groundwork/update/` yourself. When the command refuses (exit 2), show
    its message verbatim and stop: it wrote nothing. A refusal that names a
    `--kept` or `--skipped` path means the flag and the file disagree; fix
    the flag, never the file, and run it again. Relay the command's summary
    line in the report.
11. **Report, briefly,** and offer a commit: what was applied, kept, skipped
    and resolved, each pack's wiring applied and skipped, the gate's result,
    the `setupSteps` still to run, and that a Claude Code restart may be
    needed before new hooks take effect. When the update removed the guard
    hooks, say that they now run only where the `groundwork` plugin is
    installed, so every contributor installs it once and a cloud session has
    none, and name each copy `plan.plugin.keeps` lists with its reason. Offer to stage the update with
    `git add -- <touched>` only: the full set step 5 listed (every written,
    deleted or renamed path, both ends of a rename including its
    `renamedTo`, the `.claude/skills/customize/` payload files and the
    wiring files), plus the lock, the ledger and `.groundwork/base/`, and to commit it as
    `chore(groundwork): update baseline <a> -> <b>`. This skill does not
    commit unless the user accepts that offer, and it must never make a
    commit unasked. Never push.
