# Step 3 — Round 1: deterministic tailoring: detail

> Full text of Step 3 from `SKILL.md`. Read this whole file before applying Round 1's edits, and re-read it after a compaction: a compacted session keeps only the start of `SKILL.md`.

## Step 3 — Round 1: deterministic tailoring

**How to write, in both modes.** Make every Round 1 write and delete with the
Write or Edit tool where one can do it, not a shell command, because Claude
Code's sandbox can make `.claude/` paths read-only for shell commands. Follow
`pack-install.md`'s section **Write with the file tools, then check** for all
of Round 1, not only for packs: re-hash what you wrote (after token
substitution and retargeting), read back each settings edit, and check that
each deleted file is absent. A delete the sandbox refuses goes to the user as
an exact command.

While any path is not applied, list it with its error and stop: Round 2 does
not start. A fresh bootstrap has no progress record, so have the user run
`/customize` again, and then compare each edit with the project first, so that
none is made twice.

In adopt mode, `round1.installed` lists only paths that landed with every
planned edit made, retargeting included, and a refused write is never put in
`round1.dropped`. While a path is not applied, `progress.lastCompletedStep` is
not set to `step-3`, nor to `step-3-plugins` for a refused plugin entry, so a
later session comes back here. The later session handles every approved
addition, conflict resolution, pack and delete that is in neither
`round1.installed` nor `round1.dropped`, and compares all the wiring and
deletes with the project again, because an installed settings file can still
lack one pack's entry.

**Fresh bootstrap** applies directly, no research needed:

- **Project kind ≠ library**: if `check:exports` (publint/attw) doesn't
  apply to the chosen kind (CLI, frontend, service, plugin), remove the
  `check:exports` step from `bin/lib/verify-steps.mjs` and the
  corresponding `.github/workflows/ci.yml` line, and drop the `exports`
  field from `package.json` in favor of a `bin` field (CLI) or leave `main`/
  no public export map at all (service, plugin).
- **Runtime target = browser or both**: note that `tsconfig.base.json`'s
  `lib` and `moduleResolution` will very likely need to change — but leave
  the actual edit to Round 2's `typescript-guidance` sweep, which has full
  authority over that file and access to current bundler-resolution
  guidance you don't have without a live source.
- **Tests mandatory = warn only**: change the `test` lane in `lefthook.yml`
  and `ci.yml` from a hard failure to a non-blocking report.
- **CI depth = minimal**: drop the `test` lane's coverage gate from CI
  (still run locally); minimal keeps only format/lint/typecheck/build.
  **CI depth = thorough**: note this for Round 2 — `harness-guidance` may
  recommend additional current-best-practice lanes (e.g. a scheduled
  dependency audit) beyond what the baseline ships.
- **CI depth = thorough also adds npm grouping to Dependabot.** Append this
  block to `updates:` in `.github/dependabot.yml`, which the baseline ships
  with only the `github-actions` ecosystem, at the same two-space item
  indentation as that entry:

  ```yaml
  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
    cooldown:
      default-days: 7
    commit-message:
      prefix: "chore"
    labels:
      - "dependencies"
    groups:
      dev-dependencies:
        dependency-type: "development"
        update-types: ["minor", "patch"]
      prod-dependencies:
        dependency-type: "production"
        update-types: ["minor", "patch"]
  ```

  The baseline's comment above the `github-actions` entry says npm updates are
  deliberately not enabled here: rewrite or drop that sentence when you add the
  block, so the file does not contradict itself. Major bumps stay one PR each.
  Dependabot's `npm` ecosystem also covers pnpm, but GitHub's
  supported-ecosystems page lists pnpm only up to v10 and the baseline pins a
  newer pnpm, so when the project uses pnpm, support for its pnpm version is
  **unconfirmed**: say so in Step 7 and tell the owner to check the first
  Dependabot PR. Upstream, `dependabot-core` is adding pnpm 12 support in stages and
  GitHub's docs lag behind it: Part 1 (#16513) and Part 2 (#16517) merged on
  2026-10-09, Part 3 (#16521) is still open, and #15904 (a pnpm 12 environment
  lockfile read as an empty dependency graph) is still open. A
  `minimumReleaseAge` failure on pnpm 12.3 or newer was fixed (#16375), but
  projects that use `catalogs` or workspace `overrides` still hit open issues
  (grouped updates leave overrides stale). If the project uses `catalog:`
  entries or workspace `overrides`, tell the owner to expect failed
  or partial updates until those issues close. **At any other CI depth in a fresh bootstrap** this is not
  offered as a question (the plugin offer's question counts are fixed); it is
  only a Step 7 follow-up.

- **Agents not kept**: delete their `.claude/agents/<name>.md` file. Never
  delete `Explore`, `test-author`, or `code-implementer` even if unselected
  — they're load-bearing for the hub-and-spoke loop `CLAUDE.md` documents.
- **Packs**: nothing to do here. A fresh bootstrap's packs were installed
  (or not) by the CLI at `m3l-groundwork <dir> --pack <name>` invocation
  time, before this skill ever ran — there is no fresh-mode install path in
  `/customize` itself. To add a pack later, run
  `npx @monte3l/groundwork . --add-pack <name>`, then
  `/customize add-pack <name>`.

**Adopt mode** re-expresses each of the same five outcomes against whatever
the project actually has, instead of a named baseline path — "tests must not
hard-fail `pre-push`" is applied to _the gate the inventory found_ (jest in
CI, husky locally, whatever it is), not to `lefthook.yml`/`ci.yml` by name.
In adopt mode the Dependabot block above is never applied, because Step 0.4
did not confirm it. When `.github/dependabot.yml` already exists and has no
`npm` entry for directory "/", name the block in Step 7 as a follow-up the
owner can paste in; never create the file, and never touch an existing `npm`
entry (the project's own cadence and groups win).

Concretely, adopt-mode Round 1 applies exactly three things, all already
confirmed in Step 0.4:

- The **approved additions** — files `templates/core` would add that the
  project doesn't have and the user approved adding. For a schema 5 or later inventory, install them from the staged copy Step 0.1 already verified,
  using the bytes you read then (Step 0.1 also already checked that the
  staged files match the `absent` conflicts). Write them to the project at `path` (the
  `.staged` suffix stripped, never to the staged name), filling in the
  `__KEY__` tokens with the project's real values as you copy, same as
  staged packs. Only a **schema 1-4** inventory has no staged copy and reads
  additions from `inventory.templateRoot`; if that path no longer exists (a
  pruned `npx` cache, a deleted temp checkout), say so and ask for a CLI
  re-run rather than guessing at the baseline's contents.
- The **approved conflict resolutions** — for each divergent file the user
  decided on, apply that decision (keep theirs / take groundwork's / merge
  the named keys).
- The **approved packs** — installed from `.groundwork/packs/<name>/` (the
  CLI's staged, self-contained copy of inert `.staged` files — never
  `inventory.templateRoot`, which may not exist by the time this runs). Before installing, call
  `recommendPacks(answers)` from `pack-map.ts` (alongside this file, same
  copy mechanism as `kind-facet-map.ts`) with the now-confirmed
  `InterviewAnswers` and compare its verdict against Step 0.4's decision.
  `harness-extras`, `statusline`, `github`, `claude-github`, `supply-chain`,
  `quality`, `worktrees` and `devcontainer` never disagree (none of the eight's
  recommendation varies by kind or answer -- `worktrees` is always
  `recommended: false`, since it changes the day-to-day workflow rather than
  adding a nicety, and `claude-github` is always `recommended: false`, since
  its workflows need an auth secret and the review spends API credits on
  every PR, and `devcontainer` is always `recommended: false`, since it is
  a fresh-mode-only dev container and mise toolchain pin that no interview
  answer implies; the other five are always `recommended: true`), but `publishing`'s, `licensing`'s, `frontend`'s and `service`'s do (`publishing` and
  `licensing` are each recommended for `library`/`cli`, `frontend` only for the `frontend` kind, `service` only for the `service` kind) — if the comparison surfaces a real
  conflict there or for any future kind-scoped pack, raise it rather than
  silently overriding the user's Step 0.4 answer, mirroring Step 4's "the
  one exception" rule for guidance findings. Then install each approved pack that
  passes the comparison by reading and following
  [`pack-install.md`](pack-install.md) (same directory) in full, from its
  staged copy under `.groundwork/packs/<name>/` and the bytes Step 0.1 read.
  Its last step records each installed pack in the
  `.groundwork/installed-packs.json` ledger with `via: "adopt-round-1"`.

**Status line theme (both modes), after packs are settled above.** Only when
the `statusline` pack's own status line is in place, by the same test in both
modes: the pack's `.claude/hooks/statusline.mjs` was installed and its
`statusLine` key planted (fresh: by the CLI, so the file exists; adopt: by
this run). A "keep theirs" decision on an existing `statusline.mjs` or
`statusline-layout.mjs`, or a skipped `statusLine` key, means do not ask:
nothing would read the setting. Ask exactly **one**
question, "Use m3l-design colors for the status line?", whose default answer
is **no** (the terminal's own ANSI-16 colors). The theme is never enabled by
default: a dismissed question counts as no. Only on an explicit yes, merge
`"env": { "GROUNDWORK_STATUSLINE_THEME": "m3l-design" }` into
`.claude/settings.json`, add-only: create the `env` object if it is absent,
keep every other key in it, and when `GROUNDWORK_STATUSLINE_THEME` already
holds another value, show that value and ask before changing it. The pack
itself never sets this key. Report the choice in Step 7 either way.

**Retarget what you installed (adopt mode).** A staged skill, agent, rule or
hook still speaks the baseline's tooling. For every one you install, rewrite
each package-manager command to the project's own (`survey.shape.packageManager`;
a `package.json` script of the same purpose wins over a guessed command) and
each path to the project's real source and test directories. A project with
no package manager and no `package.json` gets its real gate in place of the
command, or the command is removed and Step 7 says the project has none.
Class every file you touched as one of two:

- **Tailored**: you rewrote the prose to fit the project.
- **Mechanically retargeted**: only the commands and paths were swapped, so
  the surrounding prose may still read oddly.

Record the mechanically retargeted files in `round1.mechanicallyRetargeted` and print it in
Step 7 under **Needs a human read**. Files under a guidance skill's
`references/` document upstream tools, so they keep their `pnpm` text: name
that exception in the report instead of editing them. Finally run each
retargeted gate command (`post-edit-verify`'s formatter, linter and type
check, for instance) once against the project's real files. When one cannot
run, because dependencies are not installed for example, report it as **not
exercised** with the reason, never as working. A planned install you drop for
any reason goes into `round1.dropped` with that reason.

**Plugins (both modes), after packs are settled above.** Build a
`PluginRecommendationContext`: `chosenPacks` is whatever the packs decision
just above actually landed on (fresh: what `--pack` installed at bootstrap
time, detectable from the installed files -- e.g. `.changeset/config.json`
means `publishing`, `.claude/skills/watching-pr-checks/SKILL.md` means `github`
(the only marker `plugin-map.ts` actually reads; the `claude-github` pack's
`.github/workflows/claude-pr-review.yml` needs no marker, since no plugin
varies by its presence; `harness-extras` and `statusline` have
no plugin that varies by their presence, so they need no marker here); adopt: the
packs Step 0.4(c) confirmed, revised by this step's own `recommendPacks`
comparison if it changed anything); `hasCustomSkills` is `false` for a fresh
bootstrap (nothing has authored a skill yet) and, for adopt mode, whatever
Step 0's survey found beyond the baseline's own known skill names and any
already-installed pack's skills (e.g. the `github` pack's three);
`dependencies` is the key names under `dependencies` and `devDependencies`
in the project's root `package.json` (the same read in both modes; a fresh
bootstrap carries only the baseline's own devDependencies, so no SDK plugin
is pre-selected there, and a monorepo whose SDK dependency sits only in a
workspace package is not pre-selected either -- the user can still pick it,
except for an integration, where `recommendIntegrations` does not return it);
`hasDesignSystem` is `true` when the project already carries its own design
system: a design-token file (`tokens.css` or `tokens.json`, at the project
root or under `design/` or `src/`), a CSS file with a Tailwind `@theme` block,
or an in-house design-system package among its `dependencies`. A bare Tailwind
config does not count, and a fresh bootstrap is `false`. It only decides
whether `frontend-design` is pre-selected, since that plugin's skill defaults
to proposing its own palette and token system. Call
`recommendPlugins(answers, context)` from `plugin-map.ts`
(alongside this file, same copy mechanism as `pack-map.ts`) with the
now-confirmed `InterviewAnswers`, and offer every entry it returns (ten, or
eleven for the `plugin` kind, whose `plugin-dev` entry comes last, or the
`frontend` kind, whose `frontend-design` entry comes last) in **one**
`AskUserQuestion` call holding three multi-select questions (a question
takes at most four options, so split the list in its fixed order: entries
1-4, 5-7, and 8 to the last entry, so 8-10 or 8-11), each option pre-selected per its entry's `recommended`
boolean with its `because` shown as the evidence -- same
"visible reasoning" principle as every other inference in this skill.

**The groundwork guards (adopt mode only).** The plugin this skill ships in
also carries guard hooks, and they do nothing in an adopted project until its
`.claude/settings.json` enables `groundwork@monte3l`. Skip this question when an
approved addition or conflict resolution already put that entry there, or when
the project sets it to `false`. Otherwise ask one question, "Turn on the
groundwork guards in this project?", whose default answer is **no**, and say what
they do: they block a hand edit to generated output, a secret written to disk,
an unsigned push while signing is on, a CommonJS construct or an import without
its extension, a source or test write on `main`, a source or test write by the
main session instead of a subagent, and a write command from a read-only
reviewer. All of them come on together. Only on an explicit yes, merge both keys
into `.claude/settings.json`, add-only:

```json
{
  "extraKnownMarketplaces": {
    "monte3l": {
      "source": { "source": "github", "repo": "monte3l/m3l-plugins" }
    }
  },
  "enabledPlugins": { "groundwork@monte3l": true }
}
```

Record the answer under `plugins` like any other plugin.

**Integrations (both modes), right after that offer.** Call
`recommendIntegrations(context)` from the same `plugin-map.ts` with the same
context. It returns a plugin only when the project's `dependencies` name that
service's SDK or CLI (for example `@sentry/node`, `@supabase/supabase-js`,
`prisma`, `wrangler`), so it is usually empty: when it is, say nothing and move
on. Otherwise offer its entries in one more `AskUserQuestion` call, in the
table's order, with none pre-selected -- every `recommended` is `false`,
because these plugins connect Claude to a live account or run unpinned code
and the user opts in -- and each `because` shown as the evidence, with its
`prerequisites` beside it (for three of the plugins they include a note that
the server starts through an unpinned `npx` launch). The tool takes two to four
options per question, so use as few multi-select questions as fit four options
each and split evenly across them, never leaving a question with fewer than two
options (five entries are 3+2, seven are 4+3). A single entry is asked as one
`Enable / Skip` question instead. Write every entry the user selected into
`enabledPlugins` and print their install commands and `prerequisites` as
described below.

Write every entry the user selected into `.claude/settings.json`'s
`enabledPlugins` (`{"<id>": true}` per entry, e.g.
`"context7@claude-plugins-official": true`) -- additive and entry-by-entry,
same discipline as the CLI's own `mergeSettingsHooks` (which owns the
`hooks` block entry-by-entry, as opposed to `mergeSettingsTopLevel`'s
whole-key-at-a-time semantics): never remove or flip an entry the project
already sets explicitly (an existing `false` is a decision the user made,
not an oversight to correct), and never touch `.claude/settings.local.json`
or the user's own `~/.claude/settings.json` scope. `claude-plugins-official`
is a built-in marketplace, so none of these entries needs an
`extraKnownMarketplaces` entry. Only `groundwork@monte3l` does.

**Committing this entry does not install the plugin for anyone.** A
project-scope `enabledPlugins: true` with no local install produces no
folder-trust auto-prompt -- Claude Code's `/plugin` Errors tab instead shows
"enabled in project settings but isn't installed here" until someone runs
the install by hand. So for every newly-`true` entry, print the exact
follow-up command in Step 7's report: `claude plugin install <id> --scope
project` (or `/plugin install <id>` inside a running session) -- the user,
and every collaborator who pulls this change, still has to run it once. Do
the same for each recommendation's `prerequisites` (the
`typescript-language-server` binary, or the Python version a plugin names) --
print them as
follow-ups, never attempt to install them.

Nothing else is touched. A project file the user didn't approve a change to
stays exactly as it was.

Run `pnpm verify` (fresh) or the project's own equivalent (adopt) after
Round 1's edits to confirm the tailored result still passes before moving to
Round 2.
