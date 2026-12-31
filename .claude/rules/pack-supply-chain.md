---
paths:
  - "templates/packs/supply-chain/**"
---

# Pack rules: `supply-chain` (`templates/packs/supply-chain/**`)

> This file is the terse checklist that auto-loads when you edit the
> `supply-chain` pack. The contract every pack shares is in
> `templates/packs/README.md`.

**What it is.** `gitleaks.yml` with a `.gitleaks.toml`, `scorecard.yml` and
`osv-scanner.yml` (Google's OSV-Scanner reusable workflows), for any
GitHub-hosted project, published or not. A pure file drop: no hooks,
settings, scripts or verify step. Modes: fresh and adopt. Budget: 3
workflows.

- **The workflows default to read-only and are not required checks by
  default; scorecard's job additionally grants `security-events` and
  `id-token` write, and each `osv-scanner.yml` job grants `security-events`
  write (to upload SARIF).** Keep `permissions` minimal and the shipped defaults unchanged.
- **They ship without an SPDX header on purpose:** a header would carry a
  project-name token that stays literal in an adopt-mode install. The
  license-header gate belongs to the fresh-only `licensing` pack. Do not
  move it here.
- **`gitleaks.yml` needs a `GITLEAKS_LICENSE` secret for an org-owned repo,**
  and `scorecard.yml` assumes a public repository. Both are in `adoptNotes`.
- **`osv-scanner.yml`'s full scan sets `fail-on-vuln: false` on purpose:** an
  adopted, established project already has findings, and a scan that is red
  from day one gets ignored. The pull-request job is the
  gate. Do not flip it without clearing the project's existing findings.
- **`osv-scanner.yml` needs `google/osv-scanner-action@*` and
  `google/osv-scanner-action/*` on the Actions allow-list** of any repository
  or org that restricts actions, or it fails at startup with no job log (this
  repo's org allowed them on 2026-11-30). It is in `adoptNotes`.
- **`osv-scanner.yml` ships vulnerabilities only, with no license check and
  no `osv-scanner.toml`:** an adopted project's license policy is unknown.
  Its comment says how to add both. This repo's own `supply-chain.yml` adds
  them (`--config` and `--licenses`), so do not copy those flags back.
- **This repo has its own copies** of the other two
  (`.github/workflows/scorecard.yml`, `supply-chain.yml`). They are separate files
  with separate pins, and `ci.md` governs the root ones. Decide per PR whether a fix
  applies to both. It has no copy of `gitleaks.yml`: `secret-scan.yml` (Betterleaks)
  scans for secrets here, while the pack still ships Gitleaks (tracker: M3L-187).
- **Actions and reusable workflows are SHA-pinned with a `# vX.Y.Z` comment.**
  Dependabot's `templates/packs/*/files/.github/workflows` entry covers the
  `osv-scanner.yml` pins.
- **The `budget` in `pack.json` must equal the real `files/` count.**

| Proof                 | Where                                               |
| --------------------- | --------------------------------------------------- |
| Installs and verifies | `packages/cli/tests/packs-supply-chain.e2e.test.ts` |
| With `publishing`     | `packs-publishing-supply-chain.e2e.test.ts`         |
| Combined              | `packs-combined.e2e.test.ts`                        |

A change to this pack alone is released by its Conventional Commit type
(`fix(packs): ...` for a fix or a change to existing behaviour,
`feat(packs): ...` for new public surface),
because packs ship inside the CLI tarball and have no release of their own.
There is no changeset.
