# Font provenance

The three font files in this directory are **Modified Versions** under the SIL
Open Font License 1.1: a Latin subset, converted to WOFF2, with the weight axis
kept. No upstream font declares a Reserved Font Name, so the original family
names stay in use. Each font's license text, with its copyright line, is in
`../licenses/`.

| File | Family | Upstream |
| --- | --- | --- |
| `atkinson-hyperlegible-next-latin-wght-normal.woff2` | Atkinson Hyperlegible Next | [googlefonts/atkinson-hyperlegible-next](https://github.com/googlefonts/atkinson-hyperlegible-next) |
| `atkinson-hyperlegible-mono-latin-wght-normal.woff2` | Atkinson Hyperlegible Mono | [googlefonts/atkinson-hyperlegible-next-mono](https://github.com/googlefonts/atkinson-hyperlegible-next-mono) |
| `inter-tight-latin-wght-normal.woff2` | Inter Tight | [rsms/inter-tight](https://github.com/rsms/inter-tight) |

## Where the files come from

Each file is the published file of a Fontsource variable package. We checked
that the SHA-256 of each file matches the file served from the package: on
2026-10-11 for the two Atkinson files, and on 2026-12-14 for Inter Tight, whose
package tarball also matched the registry's sha512 integrity value.

| File | Package | Font version | SHA-256 |
| --- | --- | --- | --- |
| `atkinson-hyperlegible-next-latin-wght-normal.woff2` | `@fontsource-variable/atkinson-hyperlegible-next@5.3.0` | `v7` | `18b2a1a39a2fa298b0ba5390aca68462669826c90925656f1c1f6796e0e1bbaf` |
| `atkinson-hyperlegible-mono-latin-wght-normal.woff2` | `@fontsource-variable/atkinson-hyperlegible-mono@5.3.0` | `v7` | `2706b1ee4f452e744ea91f7e4908cbde9c5d35521bf5ffffc71a382a2de89613` |
| `inter-tight-latin-wght-normal.woff2` | `@fontsource-variable/inter-tight@5.3.1` | `v9` | `77fefe8ca19b9f69b5284832c519e0493127c1f091f0a8936884be7721c4e618` |

Each package serves the file at
`https://cdn.jsdelivr.net/npm/<package>@<version>/files/<file>`. The Atkinson
files cover weights 200 to 800, Inter Tight 100 to 900.

## Obligations for anyone who copies these files

| Do | Why |
| --- | --- |
| Keep `../licenses/OFL-*.txt` next to the fonts, including on a deployed site | OFL condition 2: each copy carries the copyright notice and license |
| Never sell the fonts by themselves | OFL condition 1 |
| Keep the fonts under the OFL | OFL condition 5. The rest of this repository is MIT |
