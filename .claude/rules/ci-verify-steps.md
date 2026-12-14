---
paths:
  - "bin/verify.mjs"
  - "bin/lib/verify-steps.mjs"
  - "lefthook.yml"
  - ".github/workflows/ci.yml"
---

# Verify runner design record

> Moved verbatim from the root `CLAUDE.md` ("Architecture notes") so it loads only when you edit the files it governs.

- **`bin/lib/verify-steps.mjs` is the single source of truth `pnpm verify`,
  every `lefthook.yml` `pre-push` lane, and every CI job reads from --
  keyed by **group** (`format`/`lint`/`typecheck`/`build`/`test`), not by
  individual step id.** Both YAML files name a group, never a step, which
  is what lets a pack register a gate (appended to the
  emitted project's `bin/lib/verify-steps.packs.json`, a plain JSON array,
  source `templates/core/bin/lib/verify-steps.packs.json`) without either
  YAML file changing. The emitted baseline does the same
  (`templates/core/bin/lib/verify-steps.mjs` adds `CORE_STEPS` plus pack steps). Add a new
  gate to `VERIFY_STEPS` here (or `CORE_STEPS` in the baseline), not as a
  bespoke script invocation in either YAML file. (The `e2e` lane calls
  `pnpm test:e2e` directly; `gate-lane-parity` only checks verify groups.)
