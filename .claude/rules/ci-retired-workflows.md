---
paths:
  - "templates/packs/claude-github/files/.github/workflows/claude.yml"
  - "templates/packs/claude-github/files/.github/workflows/claude-pr-review.yml"
---

# Retired CI workflows (`claude.yml`, `claude-pr-review.yml`)

> Split out of `.claude/rules/ci.md`. It loads when you edit the
> `claude-github` pack's twins of these workflows, the only copies left in the
> repo; `ci.md`, which loads on `.github/**`, points here if someone brings a
> root copy back.

- **There is deliberately no automated PR review workflow.** The root
  `claude-pr-review.yml` (Anthropic's documented "Run a skill" review, the
  `code-review@claude-code-plugins` plugin posting as `claude[bot]`) was
  removed on 2026-10-03, to stay out until Anthropic fixes the bug it kept
  hitting: a green run that posts nothing is claude-code-action#1646 (this
  exact plugin and action pairing), #1499, #1852, #1523, #1679 and #1823, all
  open with no Anthropic reply and no official workaround as of 2026-10-02.
  The plugin backgrounds its sub-reviewers and the action ends the session at
  the first `result`. The last version carried three mitigations that only
  reduced it (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, `Bash(gh pr
comment:*)` in `--allowedTools`, and a `Verify Claude posted` step failing
  the job when `claude[bot]` had posted nothing) and it posted as the Claude
  GitHub App, never approving or blocking, so no ruleset check ever depended
  on it. To restore it, take the file from git history (`git log --diff-filter=D
-- .github/workflows/claude-pr-review.yml`), re-check those issues first,
  and re-add the references this change removed from `CLAUDE.md`,
  `CONTRIBUTING.md` and `docs/assurance-case.md`. The `claude-github` pack still
  ships its own `claude-pr-review.yml` twin to bootstrapped projects; that is
  deliberately unchanged here.
- **There is no `claude.yml`.** The `@claude`-mention workflow (Anthropic's
  `anthropics/claude-code-action`) was retired on 2026-10-16. It was added on
  2026-09-25 and ran 132 times, every run skipped by its `if:` gate; its
  `CLAUDE_CODE_OAUTH_TOKEN` was never set at any scope, and its job held
  `contents`, `pull-requests`, `issues` and `id-token` writes for nothing. To
  restore it, take the file from git history (`git log --diff-filter=D --
.github/workflows/claude.yml`) and redo its one-time setup: install the
  [Claude GitHub App](https://github.com/apps/claude), run `claude setup-token`,
  and `gh secret set CLAUDE_CODE_OAUTH_TOKEN --org monte3l --repos m3l-groundwork`.
  The `claude-github` pack still ships its own `claude.yml` and `claude-pr-review.yml`
  to bootstrapped projects, deliberately unchanged here.
