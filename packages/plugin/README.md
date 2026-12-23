# @monte3l/groundwork-plugin

**What this is:** a Claude Code plugin that tailors a project's TypeScript
and Claude Code setup to your specifics, either right after bootstrapping
it or when adopting it into an existing project.

The [m3l-groundwork](https://github.com/monte3l/m3l-groundwork) Claude Code
plugin, named `groundwork`. It ships the `/groundwork:customize` skill and
groundwork's guard hooks. For a freshly bootstrapped project the skill interviews
you and tailors the baseline (the standard project **harness** -- its Claude
Code agents, skills, hooks, and settings -- plus its TypeScript toolchain).
For an adopted project -- one that already existed before this tool touched
it, in **adopt mode** -- it first reconciles the CLI's survey against the
real repo. Either way it then runs a live guidance sweep over official
TypeScript and Anthropic sources.

This package is never published to npm -- it's a private workspace package,
built and typechecked like any other, but distributed only through the
central `monte3l/m3l-plugins` Claude Code marketplace (this repository ships no
marketplace of its own).

## Install

From your shell:

```bash
claude plugin marketplace add monte3l/m3l-plugins
claude plugin install groundwork@monte3l
```

Or inside a Claude Code session:

```text
/plugin marketplace add monte3l/m3l-plugins
/plugin install groundwork@monte3l
```

To add the marketplace and install in one step, use
`claude plugin install groundwork --marketplace monte3l/m3l-plugins`
(Claude Code 2.1.292 or newer) or
`/plugin install groundwork --marketplace monte3l/m3l-plugins`
(2.1.275 or newer).

The shell form installs at user scope unless you pass `--scope project` or
`--scope local`. The session form opens the plugin's details and asks you to
pick a scope. Then open a project and run `/groundwork:customize`.

A project bootstrapped by `@monte3l/groundwork` 2.0.0 or later names this
plugin in its `.claude/settings.json`, but that does not install it: every
contributor runs the commands above once. Until then none of the guard hooks
below runs. A cloud session does not add a marketplace that a repository's
settings declare
([plugins for your organization](https://code.claude.com/docs/en/plugins/org)).

> [!NOTE]
> Up to 1.10.0 the plugin was named `m3l-groundwork-customize`. Claude Code
> namespaces a plugin's skills under its manifest name, so the skill is now
> `/groundwork:customize`. If an update does not carry an existing install
> over to the new name, uninstall `m3l-groundwork-customize@monte3l` and
> install `groundwork@monte3l`.

## Settings

This plugin declares no options, so there is nothing to configure at install.
`/groundwork:customize` asks what it needs in its interview.

## Manage the plugin

| Task                               | From your shell                                                                            | Inside a session                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Update                             | `claude plugin update groundwork@monte3l`                                                  | `/plugin`, then **Installed**, the plugin, **Update now**                      |
| Update automatically               | Not available                                                                              | `/plugin`, then **Marketplaces**, `monte3l`, **Enable auto-update**            |
| Turn off or on                     | `claude plugin disable groundwork@monte3l`, then `claude plugin enable groundwork@monte3l` | `/plugin disable groundwork@monte3l`, then `/plugin enable groundwork@monte3l` |
| Uninstall                          | `claude plugin uninstall groundwork@monte3l`                                               | `/plugin uninstall groundwork@monte3l`                                         |
| Try a local change for one session | `claude --plugin-dir packages/plugin`, from the repository root                            | Not available                                                                  |
| Run an older release               | Check out its tag, `@monte3l/groundwork@X.Y.Z`, then use `--plugin-dir`                    | Not available                                                                  |

`monte3l` is not an official Anthropic marketplace, so Claude Code does not
update its plugins automatically unless you turn auto-update on. After a change
inside a session, run `/reload-plugins` to apply it.

From 2.0.0 the `@monte3l/groundwork` CLI no longer copies this skill or the
guard hooks into a project, so the plugin is the only way to get them. The
plugin's version (`.claude-plugin/plugin.json`) tracks the CLI's for
display. The marketplace pins this plugin to a CLI release tag
(`@monte3l/groundwork@X.Y.Z`), so a change here does not reach marketplace
users when it lands on `main`: it ships after the next release
and a pin-bump PR in `monte3l/m3l-plugins`.

There's no separate changelog for the plugin -- it has no release of its
own. See [`packages/cli/CHANGELOG.md`](../cli/CHANGELOG.md) for what changed
in the version this plugin's `plugin.json` currently displays.

## What it runs, fetches and writes

The plugin ships the `/groundwork:customize` skill under `skills/` and nine
guard hooks under `hooks/`. It ships **no MCP servers and no other scripts**,
and nothing runs on install.

### Guard hooks

`hooks/` is the source of these guards, with their `lib/` helpers. They need
only Node.js built-ins, so the plugin has no dependencies to install.
`node bin/sync-plugin-hooks.mjs --check` and a test fail when a hook imports
anything else or when `hooks/hooks.json` and the files disagree.

| Hook                          | Runs on                                    | Blocks                                                                                    |
| ----------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `guard-hub-src-writes.mjs`    | `Bash`, `Write` and `Edit`                 | A write to `src/` or tests from anyone but the writer spokes                              |
| `guard-branch-isolation.mjs`  | `Write` and `Edit`                         | A write to `src/` or tests while `HEAD` is `main`                                         |
| `guard-protected-paths.mjs`   | `Write` and `Edit`                         | A hand edit to `dist/` or `coverage/`                                                     |
| `guard-js-extension.mjs`      | `Write` and `Edit`                         | A relative import without its `.js` extension                                             |
| `guard-no-commonjs.mjs`       | `Write` and `Edit`                         | `require`, `module.exports`, `__dirname` and other CommonJS idioms                        |
| `guard-secret-writes.mjs`     | `Bash`, `Write`, `Edit` and `NotebookEdit` | A dotenv file, or a real secret or token, written to disk                                 |
| `guard-double-background.mjs` | `Bash`                                     | `run_in_background` stacked with `nohup`, `disown` or a trailing `&`                      |
| `guard-git-push-signed.mjs`   | `Bash`                                     | A `git push` of an unsigned or unverified commit, only where git's `commit.gpgsign` is on |
| `guard-readonly-bash.mjs`     | `Bash`                                     | A command from a read-only review agent that is not on its read allowlist                 |

Each hook does nothing in a repository that did not opt in, so a user-wide
install never polices an unrelated project. A repository opts in by carrying
`.groundwork/groundwork.lock.json`, or by enabling `groundwork@monte3l` in its
shared `.claude/settings.json`, which is how an adopted project turns the guards
on. `.claude/settings.local.json` does not count. A hook checks the repository the call acts on:
for `Write` and `Edit` the one holding the target file, so a session started
in another folder still guards a groundwork project it writes into, and for
`Bash` the working directory's and any absolute path's in the command. The
plugin's hooks never take `CLAUDE_PROJECT_DIR` as the project to guard, because a
user-wide install cannot assume the session's folder is a groundwork project.

A hook also does nothing where the session's project has its own copy in
`.claude/hooks/` and its `.claude/settings.json` or `.claude/settings.local.json`
registers it, so the two do not both run. If the settings name a copy that is not
there, the plugin's hook still runs.

### /groundwork:customize

Everything below happens only while you run
`/groundwork:customize`. In adopt mode it confirms with you what to add and how to
resolve conflicts before it edits anything; in a freshly bootstrapped project
it acts on the answers you give in its interview.

| Does                  | What                                                                                                                                                                                                                                                                    | Where                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Reads and edits files | Applies the choices above: prunes or selects parts of the baseline, and in adopt mode reconciles the survey the CLI left                                                                                                                                                | The project you run it in. Adopt mode stages inert copies under `.groundwork/` |
| Runs commands         | `git rev-parse`, `git rev-list` and `git ls-files`; a one-line `node` that computes a SHA-256 for a staged file; `pnpm verify`, or in adopt mode `node bin/check-harness.mjs` (or a copy of the grader it puts under `.groundwork/grade/` for one run and then deletes) | The project you run it in                                                      |
| Tells you to run      | `npx @monte3l/groundwork .` when the survey is missing, incomplete or unreadable, and `git restore` to recover a report that re-run removes. The plugin runs neither itself                                                                                             | Your terminal                                                                  |
| Searches and fetches  | Claude Code's own search and fetch tools, limited by the skill to the official domains below, for the live guidance sweep in Round 2                                                                                                                                    | The public web                                                                 |

The guidance sweep only searches these domains:

| Sweep                     | Domains                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic and Claude Code | `anthropic.com`, `www.anthropic.com`, `claude.com`, `www.claude.com`, `platform.claude.com`, `code.claude.com`, `docs.claude.com`, `docs.anthropic.com`, and GitHub only under the `anthropics` organization                                                                    |
| TypeScript                | `typescriptlang.org`, `www.typescriptlang.org`, `devblogs.microsoft.com` (the `/typescript/` paths), `nodejs.org` (the `/api/` paths), `typescript-eslint.io`, `arethetypeswrong.github.io`, `publint.dev`, plus the official docs of a test or build tool your interview chose |
| Tooling gaps              | `pnpm.io`, `knip.dev`, `vitest.dev`, `eslint.org`, `prettier.io`, `docs.npmjs.com`, `nodejs.org`, plus the documentation site named in the `homepage` of a tool your project already lists under `devDependencies`                                                              |

These lists are copied from the skill's own reference files, which are the
source of truth:
[`official-sources.md`](https://github.com/monte3l/m3l-groundwork/blob/main/templates/core/.claude/skills/harness-guidance/references/official-sources.md),
[`typescript-sources.md`](https://github.com/monte3l/m3l-groundwork/blob/main/templates/core/.claude/skills/typescript-guidance/references/typescript-sources.md)
and
[`tooling-sources.md`](https://github.com/monte3l/m3l-groundwork/blob/main/templates/core/.claude/skills/typescript-guidance/references/tooling-sources.md).
If search and fetch are unavailable, the skill skips Round 2 and says so.

See the [repository README](https://github.com/monte3l/m3l-groundwork/blob/main/README.md)
for the full picture, and the
[glossary](https://github.com/monte3l/m3l-groundwork/blob/main/docs/glossary.md)
for any unfamiliar term.

MIT licensed.
