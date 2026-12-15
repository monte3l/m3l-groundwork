---
paths:
  - "*.md"
  - ".claude/**/*.md"
  - ".github/**/*.md"
  - "design/README.md"
  - "docs/**/*.md"
  - "evals/**/*.md"
  - "packages/**/*.md"
---

# Markdown content rules (this repo's own docs, not `templates/**`)

> This file is the terse checklist that auto-loads when you edit this
> repo's own markdown. `templates/**` is deliberately out of scope -- it
> ships into every bootstrapped project and must stay brand-neutral. See
> [`design/source/brand-book.md`](../../design/source/brand-book.md) for
> the full m3l-design voice, and the [Callout component's
> README](../../design/source/components/Callout/README.md) for the
> alert rules below.

- **Bold, not italics or underlines, for emphasis.** The brand book calls
  this out explicitly: italics/underlines "make text appear to run
  together." Use `**bold**`. `node bin/check.mjs` (the `docs`
  verify step) fails on a stray `_x_`/`*x*` emphasis span in this repo's
  own Markdown; the agent files, research trackers and the files that
  ship into other projects are exempt (`.claude/rules/docs-check.md`).
- **A GitHub alert (`> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`) for
  anything the reader must not miss**, never a bare bold lead-in or a
  plain blockquote for the same job. GitHub renders
  each level with its own colour and icon. Match the severity to the
  content, per the Callout component's own definitions: `[!CAUTION]`
  ("`danger` -- data loss or anything irreversible"); `[!WARNING]`
  ("something that can go wrong"); `[!NOTE]`/`[!TIP]`/`[!IMPORTANT]` for
  context worth flagging but not risky. **Never stack more than two in a
  row**, and **never use `[!CAUTION]` for plain emphasis** -- both are
  the Callout README's own documented rule ("Don't stack more than two
  callouts in a row. Don't use `danger` for emphasis."), extended here to
  every alert level, not just `[!CAUTION]`.
- **Plain, direct copy.** The brand book's personality section names this
  as one of the four structural choices behind the system's voice --
  match it rather than defaulting to hedged or formal phrasing.
- **Tabular data belongs in a table**, not a prose list pretending to be
  one.
