---
paths:
  - "bin/check.mjs"
  - "bin/doc-parity.mjs"
  - "bin/lib/markdown-checks.mjs"
  - "bin/lib/parity.mjs"
---

# Docs check rules (`bin/check.mjs` and its helpers)

This repo publishes no docs site (tracker: M3L-298). Its documentation is the
Markdown in the repository, which GitHub renders, and the npm README that
`bin/build-npm-readme.mjs` generates from it.

**`node bin/check.mjs`** is the `docs` step in `bin/lib/verify-steps.mjs`'s
`build` group. It reads the repository, writes nothing, and fails on:

- any message from a parity module in its `PARITY` list. Today that is
  `bin/doc-parity.mjs`: the README's packs table (and
  `templates/packs/README.md`'s) against the pack directories and the modes they
  claim, its flags table against the flags `packages/cli/src/main.ts` declares
  in its `*_FLAGS` sets, the Node and pnpm versions it names against `engines`
  and `packageManager`, and the `/customize` skill against
  `packages/plugin/skills`. Add a pack or a flag and the README row in the same
  change, or this step fails.
- a relative link to a path the repository does not have, a link that leaves
  the repository, or a scheme other than `http`, `https` or `mailto`;
- a link to a heading that does not exist;
- an italic span, outside `ITALICS_ALLOWED` (agent files, adoption records,
  research trackers, and `templates/`, `packages/` and `evals/`, which ship
  into other projects and stay brand-neutral);
- a code fence never closed, or more than two GitHub alerts in a row;
- a `design/` file that does not match `design/SHA256SUMS`, or a file under
  `design/source/` the checksums do not list.

**Two of these files are copies.** `bin/lib/markdown-checks.mjs` follows
`monte3l/.github`'s file of the same name, and `bin/check.mjs` follows its
runner, so a fix there belongs here too. `bin/lib/parity.mjs` is the docs kit's
`lib/parity.mjs` (same owners, MIT) with only its comments changed. The flatten
step in `markdown-checks.mjs` marks code spans with a private-use character,
never NUL, as in the sibling repositories.

**`design/source/docs-kit/` is still vendored** with the rest of m3l-design,
but nothing here runs it. Never edit it: `design/SHA256SUMS` proves the copy,
and a re-sync with `sync-design.sh` replaces it.
