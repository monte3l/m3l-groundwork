---
paths:
  - "templates/packs/devcontainer/**"
---

# Pack rules: `devcontainer` (`templates/packs/devcontainer/**`)

> This file is the terse checklist that auto-loads when you edit the
> `devcontainer` pack. The contract every pack shares is in
> `templates/packs/README.md`.

**What it is.** An optional dev container that gets every tool from mise
(m3l-dev ADR 0003): `.devcontainer/Dockerfile`, `devcontainer.json`,
`devcontainer-lock.json`, plus the `mise.toml` and `mise.lock` it reads,
because `templates/core` ships no mise baseline. A pure file drop: no
hooks, settings, scripts or verify step. Mode: fresh only. Budget: all
zero. `recommended: false` in `packages/plugin/src/pack-map.ts`.

- **mise is the one tool pin.** The container never adds a Node or pnpm
  feature, option or `RUN` step: `postCreateCommand` runs
  `mise install --locked`. Keep it that way.
- **The pins follow the baseline.** pnpm in `mise.toml` equals
  `packageManager` in `templates/core/package.json`, and Node sits on the
  major in `templates/core/.node-version`. A change to either baseline pin
  also changes `mise.toml` and regenerates `mise.lock` with
  `mise lock --platform linux-x64,linux-arm64,macos-x64,macos-arm64`.
- **The mise feature version equals `min_version` in `mise.toml`.**
- **Everything is pinned by digest:** the base image in the `Dockerfile`, the
  feature in `devcontainer-lock.json`. Keep the files the same as m3l-dev's
  `.devcontainer/`, apart from the `__PROJECT_NAME__` name and the comments.
- **The Dependabot entries are a setup step, not a file edit.** A pack never
  edits YAML, so `setupSteps` appends the `devcontainers` and `docker`
  entries to `.github/dependabot.yml` with one `printf`. Keep it one line and
  in the baseline file's style, so the project's `format:check` still passes.
- **Fresh mode only:** an adopted project already pins its tools somewhere,
  and a second `mise.toml` would drift from it. `adoptNotes` says how to
  copy it by hand.
- **The `licensing` pack's `REUSE.toml` lists `mise.toml`, `mise.lock` and
  `.devcontainer/Dockerfile`.** A new file here with no header extension
  needs a glob there too, or the two packs together fail `pnpm verify`.
- **Nothing in CI builds the container.** Do not add a job that does.

| Proof            | Where                                                    |
| ---------------- | -------------------------------------------------------- |
| Pins and files   | `packages/cli/tests/templates/pack-devcontainer.test.ts` |
| Installs cleanly | `packages/cli/tests/packs-devcontainer.e2e.test.ts`      |

A change to this pack alone is released by its Conventional Commit type
(`fix(packs): ...` for a fix or a change to existing behaviour,
`feat(packs): ...` for new public surface), because packs ship inside the
CLI tarball and have no release of their own. There is no changeset.
