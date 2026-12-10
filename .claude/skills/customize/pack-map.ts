// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The pack recommendation table `/customize` reads in Step 1 to pre-select
 * which `templates/packs/` pack(s) to offer, with the evidence shown
 * alongside each recommendation -- the same "inference happens once,
 * visibly, with its reasoning attached" principle `kind-facet-map.ts`
 * documents for project kind. A stored, unit-tested module rather than a
 * judgment made afresh each run, so the same interview answers always
 * produce the same recommendation.
 */
import type { InterviewAnswers } from "./kind-facet-map.js";

export interface PackRecommendation {
  readonly name: string;
  readonly recommended: boolean;
  readonly because: string;
}

/**
 * `harness-extras`'s remaining artifacts (the compaction-handoff hook pair,
 * which carries a work summary across a compaction, and a read-only Bash
 * guard for review spokes) are harness-level, not domain-level -- they
 * apply to any TypeScript project regardless of what it's building. The
 * type-design-analyzer agent and the file-budget gate it once also carried
 * now live in the separate `quality` pack, and its status-line scripts in
 * the separate `statusline` pack.
 */
function recommendHarnessExtras(): PackRecommendation {
  return {
    name: "harness-extras",
    recommended: true,
    because:
      "its compaction-handoff hooks (which carry a work summary across a " +
      "compaction) and its read-only Bash guard for review spokes are " +
      "harness-level, not tied to any particular project kind.",
  };
}

/**
 * `statusline` is the five-row `statusLine` script (session, model,
 * context, quota, work) plus the `subagent-rows` mod, a project-local plugin
 * under `.claude/skills/` that renders the per-subagent rows, carved out of
 * `harness-extras`. Its scripts read only the stdin payload, `.git/HEAD`
 * (via `node:fs`, never a `git` subprocess) and
 * `os.freemem()`/`os.totalmem()`, and `statusLine` is the only documented
 * surface carrying live `context_window.used_percentage`: no hook event
 * receives token or context data, so "when to compact" can live nowhere
 * else. That is harness-level, so it is recommended for every project
 * kind. In adopt mode a project that already defines `statusLine` keeps its
 * own value -- it is never overwritten, so the owner decides which one to
 * run -- and a leftover `subagentStatusLine` key is deprecated but left in
 * place unless the owner asks to remove it.
 */
function recommendStatusline(): PackRecommendation {
  return {
    name: "statusline",
    recommended: true,
    because:
      "its five-row statusLine (session, model, context, quota, work) plus " +
      "the subagent-rows mod's per-subagent rows is the only surface that " +
      "exposes live context-window pressure -- no hook event receives token " +
      "data -- and reads only the stdin payload plus local git and memory " +
      "state. It does occupy five terminal rows. A project that already " +
      "defines statusLine keeps its own value (it is never overwritten) and " +
      "must decide which one to run; a leftover subagentStatusLine key is " +
      "deprecated and can be removed. It paints with the terminal's own " +
      "ANSI-16 colors; an m3l-design truecolor palette is opt-in only " +
      "(GROUNDWORK_STATUSLINE_THEME), never applied by default.",
  };
}

/**
 * `github` is three GitHub-operations skills driven by the `gh` CLI:
 * `reviewing-dependabot-prs` (classifies and batch-merges open Dependabot
 * PRs), `triaging-scan-alerts` (triages open code-scanning alerts to
 * file:line) and `watching-pr-checks`. It assumes only GitHub, which this
 * baseline's whole toolchain (CI, Dependency Review, rulesets) already does
 * -- nothing about any project kind -- and needs only `gh` CLI auth, so it
 * is recommended for every kind.
 */
function recommendGithub(): PackRecommendation {
  return {
    name: "github",
    recommended: true,
    because:
      "the baseline's toolchain already assumes GitHub (CI, Dependency " +
      "Review, rulesets), so its gh-CLI skills apply to any project kind: " +
      "classifying and batch-merging open Dependabot PRs " +
      "(reviewing-dependabot-prs), triaging open code-scanning alerts to " +
      "file:line (triaging-scan-alerts) and watching a PR's checks " +
      "(watching-pr-checks). It needs only gh CLI auth.",
  };
}

/**
 * `claude-github` is Anthropic's Claude Code GitHub Action as two
 * workflows: `claude.yml` (mention-mode, answering `@claude` in issues and
 * PRs) and `claude-pr-review.yml` (an automated Claude review comment on
 * every PR). It needs an auth secret (`ANTHROPIC_API_KEY` or a Claude
 * subscription OAuth token) configured by hand, since the pack cannot
 * create it, and the review workflow spends API credits on every PR. That
 * is a cost and setup decision no interview answer can infer, so it is
 * opt-in for every project kind -- but it stays on offer.
 */
function recommendClaudeGithub(): PackRecommendation {
  return {
    name: "claude-github",
    recommended: false,
    because:
      "it adds Anthropic's Claude Code GitHub Action as two workflows: " +
      "@claude mention-mode (claude.yml) and an automated Claude review " +
      "comment on every PR (claude-pr-review.yml). It needs an auth secret " +
      "(ANTHROPIC_API_KEY or a Claude subscription OAuth token) configured " +
      "by hand -- the pack cannot create it -- and the review workflow " +
      "spends API credits on every PR, so it is opt-in.",
  };
}

/**
 * `publishing` is a kind-scoped pack: a release pipeline (a changesets
 * version PR, then a staged, provenance-attested npm publish via trusted
 * publishing) plus a gate that the published type declarations' dependencies
 * are installable by consumers (dts-deps). Secret scanning and OpenSSF
 * Scorecard are not part of it -- they are the separate `supply-chain` pack,
 * since they apply to any repo, published or not. A `library` or `cli`
 * typically publishes an npm package; a
 * `frontend` or `service` is typically deployed instead, and a `plugin`
 * ships through a marketplace manifest, so it is not pre-selected for those
 * three -- but it stays on offer. It is fresh-mode only and
 * needs one-time npm and GitHub setup the pack cannot perform itself.
 */
function recommendPublishing(answers: InterviewAnswers): PackRecommendation {
  const recommended = answers.kind === "library" || answers.kind === "cli";
  return {
    name: "publishing",
    recommended,
    because: recommended
      ? "a library or CLI typically ships an npm package, so this pack's " +
        "release pipeline applies: a changesets version PR, then a staged, " +
        "provenance-attested npm publish via trusted publishing, with a " +
        "dts-deps gate that the published type declarations' dependencies " +
        "resolve for consumers. The repository-hygiene scans that apply to " +
        "any project, published or not, are the separate supply-chain " +
        "pack. It is fresh-mode only and needs one-time npm and GitHub " +
        "setup (the trusted publisher, the release credentials) the pack " +
        "cannot do itself."
      : "a frontend or service is typically deployed, and a Claude Code " +
        "plugin ships through a marketplace manifest, rather than published " +
        "to a package registry, so a changesets/npm release pipeline is not " +
        "recommended by default -- it is still available if this project " +
        "does publish an npm package.",
  };
}

/**
 * `licensing` is the half carved out of `publishing`: an SPDX/REUSE
 * license-header gate (`check-license-headers`) plus a `REUSE.toml`
 * template. Licensing metadata matters most for code that is distributed,
 * so it is pre-selected for a `library` or `cli`, the same kinds
 * `publishing` targets -- but it is independent of `publishing` and stays
 * on offer for every kind. It is fresh-mode only: an established project
 * fails `pnpm verify` until the one-time backfill (`git add -A`, then
 * `node bin/check-license-headers.mjs --fix`) has touched every file.
 */
function recommendLicensing(answers: InterviewAnswers): PackRecommendation {
  const recommended = answers.kind === "library" || answers.kind === "cli";
  return {
    name: "licensing",
    recommended,
    because: recommended
      ? "a library or CLI is distributed, which is where licensing metadata " +
        "matters most, so this pack's SPDX/REUSE license-header gate and " +
        "REUSE.toml template apply. It is independent of the publishing " +
        "pack. It is fresh-mode only: the one-time backfill (git add -A, " +
        "then node bin/check-license-headers.mjs --fix) has to touch every " +
        "file before pnpm verify passes, which an established project " +
        "would fail until then."
      : "a frontend, service or Claude Code plugin is less often " +
        "redistributed as source, so an SPDX/REUSE license-header gate is " +
        "not recommended by default -- it is still available, independent " +
        "of the publishing pack. It is fresh-mode only: the one-time " +
        "backfill (git add -A, then node bin/check-license-headers.mjs " +
        "--fix) has to touch every file before pnpm verify passes.",
  };
}

/**
 * `worktrees` is opt-in for every project kind: rather than adding a
 * nicety on top of the existing workflow, it changes the workflow itself --
 * every `src/`/`tests/` write must happen inside a git worktree, not the
 * main checkout. That is a day-to-day process decision for the maintainer,
 * not something any interview answer can infer, so it is never pre-selected
 * -- but it stays on offer.
 */
function recommendWorktrees(): PackRecommendation {
  return {
    name: "worktrees",
    recommended: false,
    because:
      "it changes the day-to-day workflow rather than adding a nicety on " +
      "top of it: every src/ and tests/ write has to happen inside a git " +
      "worktree instead of the main checkout. That is a process choice " +
      "for whoever works in this repo, not something any project kind " +
      "implies, so it is opt-in -- still available if parallel, isolated " +
      "worktree sessions are how this project wants to work.",
  };
}

/**
 * `supply-chain` is the half carved out of `publishing`: gitleaks secret
 * scanning, vulnerability and malicious-package scanning with OSV-Scanner,
 * and an OpenSSF Scorecard run. None depends on shipping to a registry -- a
 * deployed frontend or service leaks a secret, pulls in a vulnerable or
 * malicious dependency, or drifts on Scorecard's checks just as easily as a
 * published library -- so it is recommended for every project kind. All
 * three are CI workflows only, so it installs into an already-established
 * project without touching its code.
 */
function recommendSupplyChain(): PackRecommendation {
  return {
    name: "supply-chain",
    recommended: true,
    because:
      "secret scanning (gitleaks), vulnerability and malicious-package " +
      "scanning (OSV-Scanner) and an OpenSSF Scorecard run are useful to " +
      "any project on GitHub, published or not, and install into an " +
      "already-established project without touching its code.",
  };
}

/**
 * `quality` is the half carved out of `harness-extras`: a per-file size
 * ratchet (`check-file-budget`) over `src/` and `tests/`, and the
 * type-design-analyzer agent reviewing exported symbols' type design. Both
 * are language-level -- they apply to any TypeScript project whatever it is
 * building -- so it is recommended for every project kind.
 */
function recommendQuality(): PackRecommendation {
  return {
    name: "quality",
    recommended: true,
    because:
      "its per-file size ratchet (check-file-budget) stops src/ and tests/ " +
      "files growing unchecked and its type-design-analyzer agent reviews " +
      "the type design of exported symbols -- both are language-level, not " +
      "tied to any project kind.",
  };
}

/**
 * `frontend` is a kind-scoped pack: a read-only `ui-reviewer` agent (a
 * static accessibility review against WCAG 2.2) plus a `new-component`
 * skill that scaffolds a component by mirroring a sibling's conventions.
 * Both only have something to work on in a project that builds UI, so it
 * is pre-selected for the `frontend` kind alone -- but it stays on offer
 * for every other kind.
 */
function recommendFrontend(answers: InterviewAnswers): PackRecommendation {
  const recommended = answers.kind === "frontend";
  return {
    name: "frontend",
    recommended,
    because: recommended
      ? "a frontend project builds UI, so the pack's read-only ui-reviewer " +
        "agent (a static accessibility review against WCAG 2.2) and its " +
        "new-component skill (mirrors a sibling component's conventions) " +
        "have something to work on."
      : "not preselected because it adds a UI accessibility reviewer and a " +
        "component skill that only help a project that builds UI; it is " +
        "preselected for the frontend kind.",
  };
}

/**
 * `service` is a kind-scoped pack: a read-only `performance-analyzer` agent
 * (a static review for blocking calls and unbounded work) plus an `api-doc`
 * skill that writes an OpenAPI description from the routes the code
 * defines. Both only have something to work on in a project that serves an
 * API, so it is pre-selected for the `service` kind alone -- but it stays
 * on offer for every other kind.
 */
function recommendService(answers: InterviewAnswers): PackRecommendation {
  const recommended = answers.kind === "service";
  return {
    name: "service",
    recommended,
    because: recommended
      ? "a service project serves an API, so the pack's read-only " +
        "performance-analyzer agent (a static review for blocking calls and " +
        "unbounded work) and its api-doc skill (an OpenAPI description from " +
        "the routes the code defines) have something to work on."
      : "not preselected because it adds a performance reviewer and an " +
        "API-documentation skill that only help a project that serves an " +
        "API; it is preselected for the service kind.",
  };
}

/**
 * `devcontainer` is an optional dev container that installs Node and pnpm
 * from a `mise.toml` and `mise.lock` the pack also ships, so the container,
 * a mise machine and CI run the same pnpm and the same Node major. It is
 * fresh mode only.
 * Whether to work inside a container is a setup choice for the maintainer
 * that no interview answer implies, so it is opt-in for every project kind
 * -- but it stays on offer.
 */
function recommendDevcontainer(): PackRecommendation {
  return {
    name: "devcontainer",
    recommended: false,
    because:
      "it adds an optional dev container that installs Node and pnpm from " +
      "a mise.toml and mise.lock the pack also ships, so the container, a " +
      "mise machine and CI run the same pnpm and the same Node major " +
      "(fresh mode only). " +
      "Whether to work in a container is a setup choice no interview " +
      "answer implies, so it is opt-in.",
  };
}

/**
 * Every pack's recommendation for the given interview answers, twelve in
 * all. Four packs vary by `answers.kind` today: `publishing` and
 * `licensing` (pre-selected for a library or CLI), `frontend` (pre-selected
 * for the frontend kind) and `service` (pre-selected for the service kind).
 * `harness-extras`, `statusline`, `github`, `supply-chain`
 * and `quality` are recommended for every kind, and `claude-github`,
 * `worktrees` and `devcontainer` are opt-in for every kind.
 *
 * @example
 * ```ts
 * const picks = recommendPacks(answers).filter((r) => r.recommended);
 * ```
 */
export function recommendPacks(
  answers: InterviewAnswers,
): PackRecommendation[] {
  return [
    recommendHarnessExtras(),
    recommendStatusline(),
    recommendGithub(),
    recommendClaudeGithub(),
    recommendPublishing(answers),
    recommendLicensing(answers),
    recommendWorktrees(),
    recommendSupplyChain(),
    recommendQuality(),
    recommendFrontend(answers),
    recommendService(answers),
    recommendDevcontainer(),
  ];
}
