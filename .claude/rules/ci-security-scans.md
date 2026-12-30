---
paths:
  - ".github/workflows/scorecard.yml"
  - ".github/workflows/supply-chain.yml"
  - ".github/workflows/reuse.yml"
  - ".github/workflows/workflow-lint.yml"
  - ".github/workflows/gitleaks.yml"
  - ".github/workflows/secret-scan.yml"
  - ".github/workflows/security-audit.yml"
  - ".github/workflows/dependency-review.yml"
  - ".github/dependency-review-config.yml"
  - ".gitleaks.toml"
  - ".betterleaks.toml"
  - "osv-scanner.toml"
---

# Security scan workflow rules (Scorecard, OSV-Scanner, REUSE, Gitleaks, Betterleaks, audit)

> Split out of `.claude/rules/ci.md` so it loads only when you edit the
> scanning workflows or their config. The rules that hold for every workflow
> (SHA pins, no matrix lanes, `merge_group`) stay in `ci.md`.

- `scorecard.yml` runs
  `ossf/scorecard-action` weekly (plus on push to `main` and
  `workflow_dispatch`) and publishes results for the README badge; it
  never writes repo contents (only the SARIF upload and OIDC) and is not a
  required check. `supply-chain.yml` runs OSV-Scanner through Google's
  reusable workflows (pinned by SHA like every action): on a pull request it
  fails only on a vulnerability the PR introduces, and on push, weekly and on
  demand it scans every lockfile in the tree (the npm lockfiles under `tools/`
  too, which the daily `pnpm audit` never reads) and checks each package's
  license against the allowed list. OSV.dev includes the OpenSSF
  malicious-packages reports, so a known-malicious package fails the same
  scan. `osv-scanner.toml` holds the exemptions, each with a `reason` and an
  `effectiveUntil`; the full scan passes `--config` explicitly because the file
  is auto-loaded only for lockfiles in its own directory, and the PR scan does
  not pass it, because the base-branch scan would fail in the PR that first
  adds the file. Keep `--licenses` in step with `allow-licenses` in
  `dependency-review.yml`, and `osv-scanner.toml`'s license exemptions in step
  with `.github/dependency-review-config.yml`. It is not a required check until
  it has a clean run on `main`. Scorecard scores the **repo's** practices; the
  README's badge for the supply-chain workflow replaces a per-package score
  badge, because no free badge gives one. Bundlephobia was considered and
  rejected: it measures browser-bundle size, which doesn't apply to a bin-only
  CLI with no importable entry point (see `packages/cli/package.json`'s
  `exports`). Snyk overlaps with OSV-Scanner and `dependency-review.yml` for a
  package that has zero runtime dependencies to begin with. `reuse.yml` runs `reuse lint`
  against `REUSE.toml` (the `license-headers` verify step checks only the
  header extensions, never that REUSE itself is satisfied), and
  `workflow-lint.yml` runs actionlint and zizmor on any change to a workflow;
  both are copied from the org's `workflow-templates/` and neither is a
  required check. `gitleaks.yml` runs
  `gitleaks/gitleaks-action` (secret scanning) on the same
  push/PR/weekly/dispatch shape as `scorecard.yml`, and is a required check on
  `main`'s ruleset (the full list is in `.claude/rules/git-workflow.md`;
  CodeQL gates through code-scanning merge protection, not a check). Its
  `GITLEAKS_VERSION` is pinned above the action's own stale built-in
  default and Dependabot doesn't track it, so bump it by hand periodically;
  `GITLEAKS_LICENSE` (a free org license, required because this repo is
  org-owned) is an org-level secret set up outside this repo.
  `.gitleaks.toml` allowlists `generic-api-key` for
  `packages/cli/data/template-history.json` alone: it maps template paths to
  sha256 digests, and a path containing a word like `api` or `secret` next to
  a digest reads as a key. Do not widen it, and expect any new generated file
  that pairs names with digests to need the same scoped entry.
- `secret-scan.yml` runs Betterleaks beside Gitleaks and is not a required
  check. It is a copy of the org's `workflow-templates/secret-scan.yml`, so
  change it there. A pull request scans only its own commits, so scan the full
  history by hand before changing a filter. Dependabot does not track
  `BETTERLEAKS_VERSION` and `BETTERLEAKS_SHA256`: bump them by hand, together.
  `.betterleaks.toml` repeats the `template-history.json` exception of
  `.gitleaks.toml`, only for a value that is a bare sha256, and allows one
  design-token name by digest. Keep the two files in step.
- `security-audit.yml` runs `pnpm audit --audit-level=high` daily (and on
  dispatch) and opens one `security`-labelled issue if it fails. Root
  Dependabot has npm updates off on purpose and Dependency Review only sees
  what a PR changes, so this is the only thing that notices an advisory
  published against an already-locked dependency. It mirrors the workflow
  `templates/core` emits, except that the root copy sets up pnpm and Node with
  `pnpm/setup` (see `docs/known-gaps.md`) and the emitted one keeps
  `pnpm/action-setup`.
  `release.yml`'s `pack` job runs the same audit before any release, so the daily
  run and the release gate agree; the policy behind both is `SECURITY.md`'s
  "Dependency and code-scanning findings".
