// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Which files each guidance sweep is responsible for. A "guidance sweep" is
 * the live research pass `/customize` runs over official upstream sources for
 * one domain: `typescript-guidance` sweeps the TypeScript toolchain against
 * official TypeScript sources, and `harness-guidance` sweeps the Claude Code
 * harness against official Anthropic sources. Each sweep covers a fixed set of
 * "facets" (research topics within its domain, such as `compiler-config-flags`
 * or `hooks-lifecycle`); the interview's project "kind" (a `ProjectKind`: the
 * archetype -- library, cli, frontend, service or plugin -- the project is
 * classified as) only changes which facets get the most emphasis, never which files a
 * sweep owns. This module answers the file-ownership question.
 *
 * Used two ways: against the emitted baseline, to confirm neither sweep has a
 * blind spot in `templates/core` before reporting a clean run (unit-tested
 * directly against the real tree in `tests/domain-map.test.ts`, so a new
 * template file added later can't silently fall outside both domains without
 * a test noticing); and in adopt mode, to classify a real pre-existing
 * project's files, which is why the glob lists also cover common
 * non-baseline equivalents (`.eslintrc.*`, `jest.config.*`, `.husky/**`,
 * ...) alongside the baseline's own exact filenames.
 */

/** Simple glob support: `**` matches any sequence (including `/`), `*` matches within a segment. */
function globToRegExp(pattern: string): RegExp {
  const escapeLiteral = (segment: string): string =>
    segment.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const body = pattern
    .split("**")
    .map((part) => part.split("*").map(escapeLiteral).join("[^/]*"))
    .join(".*");
  return new RegExp(`^${body}$`);
}

export function matchesAnyGlob(
  path: string,
  globs: readonly string[],
): boolean {
  return globs.some((glob) => globToRegExp(glob).test(path));
}

/** Every TypeScript-facing file the `typescript-guidance` sweep is responsible for. */
export const TYPESCRIPT_DOMAIN_GLOBS = [
  "tsconfig*.json",
  "**/tsconfig*.json",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.ts",
  ".eslintrc.*",
  "vitest.config.ts",
  "vitest.config.js",
  "jest.config.*",
  "package.json",
  "knip.json",
  "lefthook.yml",
  "lefthook.yaml",
  ".husky/**",
  "simple-git-hooks.json",
  "pnpm-workspace.yaml",
  "turbo.json",
  "nx.json",
  "lerna.json",
  "commitlint.config.js",
  ".node-version",
  ".nvmrc",
  // Toolchain pins too: the devcontainer pack's mise baseline and container.
  "mise.toml",
  "mise.lock",
  ".devcontainer/**",
  ".prettierrc.json",
  ".prettierignore",
  "biome.json",
  "bin/*.mjs",
  "bin/*.json",
  "bin/lib/*.mjs",
  "bin/lib/*.json",
  ".github/workflows/*.yml",
  ".github/dependabot.yml",
  ".github/dependency-review-config.yml",
  "tools/release/**",
  // The org's verbatim CI starters (the Vitest job-summary reporter): test
  // tooling, the same domain as vitest.config.ts that lists it.
  "tools/ci/**",
  ".changeset/**",
  ".gitleaks.toml",
  "REUSE.toml",
  "docs/research/typescript-refresh.md",
  "src/**",
  "tests/**",
] as const;

/**
 * Harness-grader files that live under `bin/`. `bin/*.mjs` and
 * `bin/lib/*.mjs` are typescript-domain globs, so without this list the
 * grader's own rules would be swept by `typescript-guidance` -- wrong,
 * because they encode Claude Code harness guidance. The Claude Code Action
 * workflows (`claude.yml`, and the `claude-github` pack's automated-review
 * `claude-pr-review.yml`) are here for the same reason against
 * `.github/workflows/*.yml`: their trigger, action pin and model choice are
 * Anthropic guidance, not toolchain. Consulted before the typescript list in
 * `classifyPath`.
 */
export const HARNESS_OVERRIDE_GLOBS = [
  "bin/check-harness.mjs",
  "bin/lib/harness-rules.mjs",
  "bin/lib/frontmatter.mjs",
  ".github/workflows/claude.yml",
  ".github/workflows/claude-pr-review.yml",
] as const;

/** Every `.claude/`-facing file the `harness-guidance` sweep is responsible for. */
export const HARNESS_DOMAIN_GLOBS = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude/hooks/*.mjs",
  ".claude/hooks/lib/*.mjs",
  ".claude/hooks/*.js",
  ".claude/agents/*.md",
  ".claude/skills/**",
  ".claude/rules/*.md",
  ".claude/commands/**",
  ".claude-plugin/**",
  ".mcp.json",
  ".worktreeinclude",
  "CLAUDE.md",
  "docs/research/harness-refresh.md",
] as const;

/** Files neither guidance sweep governs by design -- not a gap, an explicit exclusion. */
export const NEUTRAL_GLOBS = [
  "README.md",
  ".gitignore",
  ".npmrc",
  ".gitattributes",
] as const;

export type DomainClassification =
  "typescript" | "harness" | "neutral" | "uncovered";

/**
 * Classifies one emitted-project-relative path (POSIX-separated) into a
 * domain. `extraGlobs` lets a caller (adopt mode's inventory, for a project
 * with unconventional paths) extend classification for one call without
 * mutating the shared glob lists -- each entry pairs a domain with its own
 * extra patterns.
 */
export function classifyPath(
  path: string,
  extraGlobs?: {
    typescript?: readonly string[];
    harness?: readonly string[];
  },
): DomainClassification {
  if (matchesAnyGlob(path, HARNESS_OVERRIDE_GLOBS)) return "harness";
  if (matchesAnyGlob(path, TYPESCRIPT_DOMAIN_GLOBS)) return "typescript";
  if (matchesAnyGlob(path, HARNESS_DOMAIN_GLOBS)) return "harness";
  if (matchesAnyGlob(path, NEUTRAL_GLOBS)) return "neutral";
  // extraGlobs is consulted last -- it extends classification for paths the
  // shared lists don't cover, never overrides an explicit domain or neutral
  // verdict the shared lists already reached.
  if (extraGlobs?.typescript && matchesAnyGlob(path, extraGlobs.typescript))
    return "typescript";
  if (extraGlobs?.harness && matchesAnyGlob(path, extraGlobs.harness))
    return "harness";
  return "uncovered";
}
