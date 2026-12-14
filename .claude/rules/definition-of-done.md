---
paths:
  - "REUSE.toml"
  - "bin/check-license-headers.mjs"
---

# The SPDX header rule (Definition of Done detail)

> Loads when you edit the license-header gate. The Definition of Done itself
> is CLAUDE.md's "Definition of Done", which loads in every session; this
> file keeps only the header rule's detail.

**A new tracked file outside `templates/**` needs an SPDX header** (a
`SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors` +
`SPDX-License-Identifier: MIT` line comment, near the top -- see
`bin/check-license-headers.mjs`) if its extension is `.ts`/`.mjs`/`.js`/
`.sh`/`.yml`/`.yaml`, or a glob in `REUSE.toml` otherwise (JSON, Markdown,
and the handful of dotfiles listed there never carry an inline header).
`node bin/check-license-headers.mjs --fix` inserts it. A file under neither
umbrella fails the `license-headers` verify step outright -- add a glob to
`REUSE.toml` in the same commit rather than widening the header-extension
set for one file (`HEADER_EXTENSIONS` in `bin/check-license-headers.mjs` is
hard-coded and no test pins it).
