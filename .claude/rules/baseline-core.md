---
paths:
  - "templates/core/**"
---

# Baseline rules (`templates/core/**`)

> This file is the terse checklist that auto-loads when you edit the
> baseline, exactly what the CLI emits into every fresh project. Its own
> `templates/core/CLAUDE.md` describes the emitted project; this file is
> about changing the template.

- **Brand-neutral.** `templates/**` ships into other people's projects, so
  no m3l-design styling, no monte3l names (two exceptions: `templates/core`
  links the project's own repo URL, `monte3l/m3l-groundwork`, in `README.md`
  and `CLAUDE.md`, and names the `groundwork@monte3l` plugin and its
  marketplace where a project needs them), and the `docs.md` rule does not
  apply here.
- **The caps bind the baseline.** At most 5 agents, 8 skills, 10 hooks, 3 CI
  workflows and 12 root scripts, and 0 gates that only check documentation
  about the repo. Adding one means removing or merging one first.
  `packages/cli/src/caps.ts` is the one place the numbers live.
- **A new file needs a domain.** Update `packages/plugin/src/domain-map.ts`
  in the same commit, or its test fails.
- **The grader twins must agree.** `bin/lib/harness-rules.mjs` and
  `bin/lib/toolchain-rules.mjs` mirror `packages/cli/src/harness/` and
  `src/toolchain/`. Change both sides together.
- **A new walker or copy step over this tree restores escaped file names**
  (`_gitignore`, `_npmrc`, `_npmignore`, and `_package-lock.json` for a
  pack's nested lockfile). `templates/core/package.json` is
  not escaped, because `caps.ts` reads it directly.
- **`pnpm test:e2e` is mandatory before calling a change done.** It has
  caught real bugs a unit-test mock hid.
- **Most hook and skill tests live in `packages/cli/tests/templates/`**
  (run them with `pnpm vitest run packages/cli/tests/templates`), but
  `post-edit-verify` and `verify-steps`, which have a root twin, are tested
  from `packages/cli/tests/` itself, as are the plugin's `guard-hub-src-writes`
  and its Bash scan (`guard-hub-bash-writes.test.ts`).
  Run those too when you change a twinned file. `nudge-invariants` is
  root-only and has no `templates/core` twin; its test sits in the same folder.
- **Dispatch `baseline-impact-reviewer`** alongside `code-reviewer` on any
  diff that touches this tree.

## Design record

> Moved verbatim from the root `CLAUDE.md` ("Architecture notes") so it loads only when you edit the files it governs.

- **`templates/core`'s caps bind the baseline only, verified by counting
  (`packages/cli/src/caps.ts`'s `countBaselineCaps`/`CAP_LIMITS`), not
  every installed pack on top of it:** ≤5 agents, ≤8 skills, ≤10 hooks
  (today 7 skills and one hook: `/customize` and the guards ship in the
  groundwork plugin and are not counted), ≤3 CI workflows, ≤12 root `package.json` scripts (the five things `caps.ts` counts); by
  convention, 0 gates that exist only to check documentation about the repo itself.
  Adding a new agent/skill/hook/workflow/script to `templates/core` means
  removing or merging an existing one first -- `caps.ts` is the one place
  the cap numbers and the counting logic live, so `report.ts` (the
  adoption-report table) and `main.ts` (the fresh-mode post-`--pack`
  summary) can't state a different number for the same cap. A pack
  declares its own `budget` delta in `pack.json`, checked by a structural
  test against its own `files/` tree's actual contents -- see
  `templates/packs/README.md`.
- **`templates/core/pnpm-workspace.yaml` carries two supply-chain settings
  that a fresh install depends on.** `trustPolicy: no-downgrade` fails an
  install when a package loses trust evidence (provenance, trusted
  publishing); a false positive gets a narrow `trustPolicyExclude` entry with a
  reason, never a weaker policy. `overrides: minimatch: ^11.0.1` closes
  GHSA-g3hv-75wg-m249, which has no patched 10.x; today `eslint-plugin-tsdoc`
  (pinning `@typescript-eslint/utils ~8.56`) is the only package that would
  still lock a 10.x. It needs `eslint-plugin-import-x` >= 4.18 (4.17 imports
  `makeRe`, which minimatch 11 removed), so `package.json` keeps that floor:
  raise the override and the floor together, never one alone. Drop the
  override when `pnpm why minimatch` shows no 10.x in a fresh emit. The root
  repo has its own copy of the same override (`docs/security-review.md`).
