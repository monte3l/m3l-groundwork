# GitHub blueprint

How this repository's GitHub setup is put together, and how to reproduce it
for a new monte3l repository. It is a reference for people setting up a
repo, not a description of the CLI. [`CLAUDE.md`](../CLAUDE.md) and the
`.claude/rules/` files stay the detailed, agent-facing source; this page
distills the parts that live on GitHub's side.

> [!NOTE]
> Every item in the settings checklist was applied by hand and confirmed on
> 2026-10-04 (see "GitHub settings live outside the repo" in
> [`known-gaps.md`](known-gaps.md)). Live values
> are not copied into this page: each "today" cell names the read-only
> `gh api` command that returns it. Read each change command against the
> linked GitHub docs page before running it on a new repository: they
> change organization and repository settings.

## Why a template repository is not enough

GitHub's template repositories copy files and, optionally, branches. GitHub
documents that much and stops there; it does not list what is left behind
([creating a template repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-template-repository)).
Community threads confirm the rest is not carried over, but those are not
official sources.

| Carried by a template repo | Not carried, needs the API or org setup   |
| -------------------------- | ----------------------------------------- |
| Files and folders          | Rulesets and branch protection            |
| Optionally all branches    | Secrets, variables and environments       |
|                            | Actions permissions and policy            |
|                            | Security features (scanning, alerts)      |
|                            | Labels and custom property values         |
|                            | Merge, auto-delete and PR-access settings |

Git LFS files are also excluded. So the blueprint splits into four layers,
each with its own delivery mechanism.

## The four layers

| Layer                    | What it holds                                                                                                                                             | Delivered by                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| L1 repo files            | Workflows, `dependabot.yml`, `LICENSE`, `CODEOWNERS` if used, `.gitattributes`, `.editorconfig`                                                           | The repo itself. In this project, `templates/core` plus the `claude-github`, `supply-chain`, `licensing` and `publishing` packs. |
| L2 organization defaults | `CODE_OF_CONDUCT`, `CONTRIBUTING`, `SECURITY`, `SUPPORT`, `GOVERNANCE`, issue and PR templates, `FUNDING.yml`, `profile/README.md`, `workflow-templates/` | The public [`monte3l/.github`](https://github.com/monte3l/.github) repository                                                    |
| L3 per-repo settings     | Rulesets, merge settings, Actions permissions, security toggles, environments, labels, immutable releases                                                 | Repository REST API calls, scripted and idempotent                                                                               |
| L4 organization policy   | Default repository permission, secret visibility, app installation scope, fork-PR approval, SHA pinning, defaults for new repositories                    | Organization settings, applied by an organization owner                                                                          |

The lookup rules that shape L2, from GitHub's docs on
[default community health files](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file):

- A default file is used only when a repository has no file of that type.
- `LICENSE` cannot be a default. `CODEOWNERS` and `dependabot.yml` are not on
  the supported list either, so they stay in each repository.
- Issue templates, PR templates and `config.yml` must sit under
  `.github/ISSUE_TEMPLATE/` or `.github/`. `FUNDING.yml` must be in `.github/`.
- Workflow templates live in `workflow-templates/`, with a
  `<name>.properties.json` beside each one
  ([workflow templates](https://docs.github.com/en/actions/how-tos/reuse-automations/create-workflow-templates)).

## Reference instance: `monte3l/m3l-groundwork`

The values below are the target for a new repository. Where a value is
live state that can change, the cell gives the read-only command instead.

### `main` ruleset (L3)

| Setting                    | Value                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Target                     | `~DEFAULT_BRANCH`, enforcement `active`                                                                                                                                      |
| Bypass actors              | None, so nobody can push, force-push or delete `main`                                                                                                                        |
| Rules                      | `deletion`, `non_fast_forward`, `required_signatures`                                                                                                                        |
| Pull request               | 1 approval from someone with write access who is not the author, last push approved by someone else, threads resolved, stale reviews dismissed. Code-owner review is off     |
| Required status checks     | `verify`, `Dependency Review`, `Secret scan`, `DCO sign-off` and `Commit lint`, each pinned to its producing app by `integration_id`. This repository also requires `Replay` |
| Code scanning              | No new CodeQL alert of error severity or of high or critical security severity. GitHub does not apply this rule to a Dependabot PR                                           |
| Merge queue                | Squashes each PR and tests it on top of `main`                                                                                                                               |
| Up-to-date branch required | No (`strict_required_status_checks_policy: false`), because the merge queue does that job                                                                                    |

Why these choices: approvals are 1 because an owner's PR needs the other owner,
and the auto-merge App approves a patch or minor Dependabot update; with a
single maintainer the value has to be 0, since nobody can approve their own PR
and a requirement would force a standing bypass. Rebase-merge is excluded
because GitHub cannot sign the rewritten commits. The merge queue keeps two PRs
that each pass from combining into a broken `main`, without a re-run and a
re-approval per open PR after each merge. CodeQL is a code-scanning rule and not
a required check, because its default setup never reports on a merge-queue
commit. [`.claude/rules/git-workflow.md`](../.claude/rules/git-workflow.md) has
the full reasoning.

GitHub can import and export a ruleset as JSON ([managing
rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/managing-rulesets-for-a-repository)),
and [`github/ruleset-recipes`](https://github.com/github/ruleset-recipes)
publishes importable examples. The `integration_id` value is GitHub's own app
(15368 is GitHub Actions), so it is the same in every organization. A check
produced by a different app needs that app's id instead.

### Environments (L3)

| Environment    | Protection                                                                                                   | Holds                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `release`      | Two required reviewers, `main` only, read it with `gh api repos/monte3l/m3l-groundwork/environments/release` | `RELEASE_APP_*` secrets (npm trusted publishing uses OIDC) |
| `env-janitor`  | `main` only                                                                                                  | `JANITOR_APP_*` secrets                                    |
| `slack-alerts` | `main` only                                                                                                  | `SLACK_ALERTS_WEBHOOK_URL`                                 |

### Actions and security (L3, L4)

| Area                                                                                                      | Read it with                                                                                                | Target                           |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Workflow token default, workflows approving PRs                                                           | `gh api repos/monte3l/m3l-groundwork/actions/permissions/workflow`                                          | Read-only token, PR approval off |
| Fork PR approval                                                                                          | `gh api repos/monte3l/m3l-groundwork/actions/permissions/fork-pr-contributor-approval`                      | All external contributors        |
| Allowed actions, SHA pinning                                                                              | `gh api repos/monte3l/m3l-groundwork/actions/permissions`                                                   | Selected, SHA pinning required   |
| Secret scanning, push protection, Dependabot alerts and security updates, private vulnerability reporting | `gh api repos/monte3l/m3l-groundwork --jq .security_and_analysis`                                           | On                               |
| Code scanning                                                                                             | CodeQL default setup, so no `codeql.yml`; `gh api repos/monte3l/m3l-groundwork/code-scanning/default-setup` | Same                             |
| Immutable releases                                                                                        | `gh api repos/monte3l/m3l-groundwork/immutable-releases`                                                    | On (see below)                   |
| Tag protection                                                                                            | `gh api repos/monte3l/m3l-groundwork/rulesets` (the `tags` ruleset)                                         | Tag ruleset                      |

### Files that ship in the repository (L1)

Every action in every workflow is pinned by commit SHA with a version
comment, every job has a `timeout-minutes`, and top-level `permissions` are
either `{}` or read-only (`contents: read` in `ci`, `commit-lint`,
`dependency-review`, `labeler`, `reuse`, `scancode` and `workflow-lint`;
`read-all` in `scorecard`), then widened per job. `dependabot.yml`
covers `github-actions` and three pinned-tool npm directories
(`tools/release`,
`templates/packs/publishing/files/tools/release` and
`tools/mutation`). Community files at the root: `README`,
`CONTRIBUTING`, `CODE_OF_CONDUCT`, `SECURITY`, `GOVERNANCE`, `ROADMAP`,
`LICENSE`, plus `.editorconfig` and `.gitattributes` (check with `ls -a`;
GitHub's community profile does not list them). The issue forms are the
org's: the repository has no `.github/ISSUE_TEMPLATE/`, because one local file
hides every org form. The PR template lives under `.github/`. `ROADMAP.md` has
the five sections of the org's
[tracking policy](https://github.com/monte3l/.github/blob/main/blueprint/tracking.md),
and the decision records are kept in the owners' private planning space,
not in the repository. Read GitHub's own view with
`gh api repos/monte3l/m3l-groundwork/community/profile`.

`scancode.yml` runs `aboutcode-org/scancode-action` with `check-compliance`,
and `policies.yml` lists the licenses the repository may contain. REUSE trusts
what a file declares, so a copied third-party file with only a license notice
passes `reuse lint` under the catch-all MIT entry. ScanCode reads the text and
fails on a license the policy does not list. `scancode-config.yml` ignores the
files that only name a license. The action is beta, so `ScanCode` is not a
required check. license-eye and ORT are not used: they overlap `reuse lint` and
`dependency-review`, and the repository ships no runtime dependencies.

`.github/CODEOWNERS` names both org owners, so GitHub asks both to review every
PR. It is not enforced: `require_code_owner_review` is off, because the
Dependabot auto-merge App cannot be a code owner and its approval must count.
Not present, by choice or not yet: `SUPPORT.md`, `FUNDING.yml`, and a
`.github/release.yml` release-notes config.

## Applying the blueprint to a new repository

1. Create the repository from `templates/core` with the CLI, adding
   `--pack github` (the `gh`-CLI skills), `--pack claude-github` (the Claude
   Action workflows), `--pack supply-chain`, `--pack licensing` and `--pack publishing` as needed.
2. Confirm the organization policy (L4) is in place. The L2 defaults come
   from [`monte3l/.github`](https://github.com/monte3l/.github), which
   needs no per-repository step.
3. Compare the new repository with the blueprint, then apply it:
   `bin/apply-repo-baseline.sh monte3l/REPO --check`, then `--apply`. The
   script and its data are in
   [`monte3l/.github`](https://github.com/monte3l/.github/tree/main/blueprint),
   and it covers the repository-scope rows of the checklist below (settings,
   Actions policy, security toggles, both rulesets, labels). Environments
   and organization policy stay manual.
4. Run `--check` again. It should report no drift.

## Settings checklist

These are the changes a new repository needs. They were applied by hand to
this repository and organization and confirmed on 2026-10-04.
**An organization owner runs them.**
Replace `REPO` with the repository name.

> [!NOTE]
> Immutable releases are on. GitHub locks a release's assets when it is
> published as immutable
> ([announcement](https://github.blog/changelog/2025-10-28-immutable-releases-are-now-generally-available/)),
> so `release.yml` attaches every asset to a draft release first and publishes
> last. `@monte3l/groundwork@1.1.1` was published that way and passes
> `gh release verify`. A workflow that uploads an asset after publishing would
> fail.

### Organization (L4)

| #   | Change                                                 | Command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Default repository permission below admin              | `gh api -X PATCH orgs/monte3l -f default_repository_permission=read`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2   | Workflows may not approve PRs; read-only token         | `gh api -X PUT orgs/monte3l/actions/permissions/workflow -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 3   | Approve fork-PR runs for all external contributors     | `gh api -X PUT orgs/monte3l/actions/permissions/fork-pr-contributor-approval -f approval_policy=all_external_contributors`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4   | Require SHA pinning, allow selected actions only       | `gh api -X PUT orgs/monte3l/actions/permissions -f enabled_repositories=all -f allowed_actions=selected -F sha_pinning_required=true`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 5   | Allowlist for row 4                                    | `gh api -X PUT orgs/monte3l/actions/permissions/selected-actions -F github_owned_allowed=true -F verified_allowed=false -f 'patterns_allowed[]=anthropics/claude-code-action@*' -f 'patterns_allowed[]=ossf/scorecard-action@*' -f 'patterns_allowed[]=gitleaks/gitleaks-action@*' -f 'patterns_allowed[]=changesets/action/*' -f 'patterns_allowed[]=pnpm/action-setup@*' -f 'patterns_allowed[]=pnpm/setup@*' -f 'patterns_allowed[]=zizmorcore/zizmor-action@*' -f 'patterns_allowed[]=fsfe/reuse-action@*' -f 'patterns_allowed[]=aboutcode-org/scancode-action@*' -f 'patterns_allowed[]=googleapis/release-please-action@*' -f 'patterns_allowed[]=editorconfig-checker/action-editorconfig-checker@*' -f 'patterns_allowed[]=google/osv-scanner-action/*'` |
| 6   | Limit the two shared org secrets to named repositories | `gh secret set CLAUDE_CODE_OAUTH_TOKEN --org monte3l --repos REPO`, and the same for `GITLEAKS_LICENSE` (each prompts for the value). `--repos` must list every consuming repository. This repository uses neither any more, see the updates below. Read with `gh api orgs/monte3l/actions/secrets`.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 7   | Scope the Claude and Cloudflare GitHub Apps            | Organization settings, GitHub Apps, Configure, Only select repositories. The Cloudflare app does not appear in the organization's installations, so check the owner account too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8   | Security defaults for new repositories                 | Create a code security configuration and set it as the default for new public repositories, see [choosing a security configuration](https://docs.github.com/en/code-security/securing-your-organization/introduction-to-securing-your-organization-at-scale/choosing-a-security-configuration-for-your-repositories). Enable Dependabot alerts and security updates, secret scanning, push protection, private vulnerability reporting and code scanning default setup. Applied on 2026-11-30: `gh api -X PUT orgs/monte3l/code-security/configurations/281064/defaults -f default_for_new_repos=public` made `monte3l-default` the default. An owner turned private vulnerability reporting on in it the same day.                                               |

**Update, 2026-10-16.** This repository no longer uses
`anthropics/claude-code-action`: `claude.yml` was retired (see
`.claude/rules/ci.md`). The org settings above are unchanged by that. Row 5's
`anthropics/claude-code-action@*` pattern, row 6's `CLAUDE_CODE_OAUTH_TOKEN`
(which was never set) and the Claude App in row 7 are no longer needed by this
repository, and stay in the organization until someone removes them.

**Update, 2026-11-30.** Every third-party `uses:` in the workflows of all seven
organization repositories, and in this repository's starter packs, was checked
against the allowlist. `changesets/action@*` and `google/osv-scanner-action@*`
matched nothing (only their sub-path forms are used) and were removed;
`editorconfig-checker/action-editorconfig-checker@*` and
`google/osv-scanner-action/*` were already in the organization but not in this
table, which now lists them. `anthropics/claude-code-action@*` is kept because the `claude-github` pack and
`monte3l/.github`'s `claude.yml` template use it. Row 5 above is the list as
applied.

**Update, 2026-12-31.** This repository no longer runs Gitleaks: `Secret scan`
(`secret-scan.yml`, run by Betterleaks) replaced it as the required check, and it
needs no secret and no third-party action. The org settings above are unchanged by
that. Row 6's `GITLEAKS_LICENSE` is still shared with this repository until it is
deleted. Row 5's `gitleaks/gitleaks-action@*` pattern is still needed by a project
in the organization that installs the `supply-chain` pack, whose `gitleaks.yml`
uses that action.

Row 4 is the largest change. Rows 4 and 5 must go together, and row 5 must
list every third-party action a workflow uses. A pattern matches the exact
`owner/repo` path, so an action referenced by sub-path needs its own
coverage: `release.yml` used `changesets/action/pack@SHA` and three siblings,
which `changesets/action@*` does not match, so row 5 also allows
`changesets/action/*`. Releases now go through the shared `release-prepare.yml`
in `monte3l/.github`, which runs `googleapis/release-please-action`; the
allowlist applies to the actions a called workflow uses too, and a missing
entry fails the run at startup, where it cannot be re-run. The
`changesets/action/*` pattern stays in the organization: this repository no
longer uses it, but the `publishing` pack's `release.yml` does. GitHub documents `*` as a general wildcard (`octocat/*` allows a
whole organization) but does not spell out sub-path matching, so the first
`release.yml` run after row 5 was the test. It passed: `1.0.0-rc.3`
(2026-10-03), the first release after row 5 was fixed in #81, ran
`changesets/action/pack` and its siblings under `changesets/action/*`. Sub-path
matching still holds: since 2026-11-30 only `google/osv-scanner-action/*` covers
the reusable workflows `supply-chain.yml` calls, and that workflow runs green. To recompute the list, run
`grep -rhE '^\s*-?\s*uses:' .github | sed -E 's/^\s*-?\s*uses:\s*//; s/ #.*//' | sort -u`
and remove the `actions/` and `github/` entries, which `github_owned_allowed`
covers.

### Repository (L3)

| #   | Change                                                                 | Command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9   | Same three Actions changes as rows 2 to 4, at repository scope         | Repeat rows 2, 3 and 4 with `repos/monte3l/REPO/actions/...` in place of `orgs/monte3l/actions/...`                                                                                                                                                                                                                                                                                                                                                                                                  |
| 10  | Turn off rebase-merge in the repository settings, matching the ruleset | `gh api -X PATCH repos/monte3l/REPO -F allow_rebase_merge=false`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 11  | Labels the automation applies                                          | The labels are defined in the org blueprint's `blueprint/labels.json` (`monte3l/.github`), and `.github/bin/apply-repo-baseline.sh monte3l/REPO` creates them, so there are no colours to copy here. Dependabot applies `dependencies` to every update PR. A repository bootstrapped from `templates/core` also needs `security`: the baseline's scheduled audit opens its failure issue with that label. This repository's `security-audit.yml` does the same, so the `security` label exists here. |
| 12  | Tag ruleset                                                            | `gh api -X POST repos/monte3l/REPO/rulesets --input tag-ruleset.json`, with the file below                                                                                                                                                                                                                                                                                                                                                                                                           |
| 13  | Add Secret scan to the required checks                                 | Fetch the ruleset, append the check, send it back, see below                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 14  | Stop self-approval of releases                                         | `gh api -X PUT repos/monte3l/REPO/environments/release --input release-env.json`, with the file below                                                                                                                                                                                                                                                                                                                                                                                                |

`bin/apply-repo-baseline.sh` in `monte3l/.github` covers rows 9 to 13: the
blueprint's `main` ruleset already requires `Secret scan`, so row 13 only matters
for a repository whose ruleset predates that. Row 14 is not in it, because
reviewer ids are specific to each repository.

Row 12, `tag-ruleset.json`. Tag creation stays allowed, so the release flow
can still tag. Updating or deleting a tag is blocked, and nobody can bypass
it:

```json
{
  "name": "tags",
  "target": "tag",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["~ALL"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "update" }
  ]
}
```

Row 13. Get the ruleset id from `gh api repos/monte3l/REPO/rulesets`, then:

```sh
gh api repos/monte3l/REPO/rulesets/ID \
  | jq '{name, target, enforcement, bypass_actors, conditions, rules}
        | (.rules[] | select(.type == "required_status_checks").parameters.required_status_checks)
          += [{"context": "Secret scan", "integration_id": 15368}]' \
  > ruleset.json
gh api -X PUT repos/monte3l/REPO/rulesets/ID --input ruleset.json
```

`Secret scan` has to pass on `main` at least once first, and the check name must
match the workflow's job name exactly. Check it in the last run on `main`.

Row 14, `release-env.json`. A `PUT` replaces the environment's rules, so
the reviewers must be listed again or they are removed. The ids below are
the two current reviewers:

```json
{
  "prevent_self_review": true,
  "reviewers": [
    { "type": "User", "id": 174143562 },
    { "type": "User", "id": 175209881 }
  ],
  "deployment_branch_policy": {
    "protected_branches": false,
    "custom_branch_policies": true
  }
}
```

With `prevent_self_review` on, whoever triggers a release run cannot approve it,
so the other reviewer must. That is the point, and it means a release run waits,
at `Prepare` and again at `publish`, whenever the second reviewer is away.

For the applied state, see "GitHub settings live outside the repo" in
[`known-gaps.md`](known-gaps.md).

## Sources

| Topic                   | GitHub documentation                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Template repositories   | [Creating a template repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-template-repository)                                                                                                                                                                                                         |
| Organization defaults   | [Creating a default community health file](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file)                                                                                                                                                                       |
| Issue forms             | [Configuring issue templates](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository)                                                                                                                                                                  |
| Rulesets                | [Managing rulesets for a repository](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/managing-rulesets-for-a-repository), [available rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) |
| Actions hardening       | [Secure use reference](https://docs.github.com/en/actions/reference/security/secure-use)                                                                                                                                                                                                                                                            |
| Actions settings (API)  | [Permissions REST API](https://docs.github.com/en/rest/actions/permissions)                                                                                                                                                                                                                                                                         |
| Security configurations | [Choosing a security configuration](https://docs.github.com/en/code-security/securing-your-organization/introduction-to-securing-your-organization-at-scale/choosing-a-security-configuration-for-your-repositories)                                                                                                                                |
| Custom properties       | [Managing custom properties](https://docs.github.com/en/organizations/managing-organization-settings/managing-custom-properties-for-repositories-in-your-organization)                                                                                                                                                                              |

> [!NOTE]
> Organization-level rulesets need the Team plan or higher
> ([changelog](https://github.blog/changelog/2025-06-16-organization-rulesets-now-available-for-github-team-plans/)).
> The monte3l organization is on the Free plan, so rulesets are set per
> repository and custom-property targeting is not available yet.
