# Decisions

Decisions that shaped this project, one file each, in the order they were made.
A record says what was decided, what was considered and why, so the question
does not return without new facts. The format is the minimal MADR
([adr.github.io/madr](https://adr.github.io/madr/)): copy
[`0000-template.md`](0000-template.md), number it and fill it in. The rule for
what is a decision, and what is a limit or an issue, is the org's
[tracking policy](https://github.com/monte3l/.github/blob/main/blueprint/tracking.md).

A record is not edited once it is accepted. A later decision that replaces it
says so, and the old one is marked superseded with a link forward.

| Record                                          | Decision                                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------- |
| [0001](0001-add-pack-stages-only.md)            | `--add-pack` stages only; the installed-packs ledger lives in `.groundwork/`           |
| [0002](0002-update-stages-three-way.md)         | `--update` stages a three-way merge; a tracked lock and base record what was installed |
| [0003](0003-register-pack-writes-the-ledger.md) | `--register-pack` records a pack already present by writing only the ledger            |
| [0004](0004-record-update-in-the-cli.md)        | `--record-update` records an applied update; `/customize update` keeps the judgement   |
