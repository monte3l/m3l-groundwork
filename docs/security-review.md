# Security review record

> **In plain terms:** this is the dated record OpenSSF Best Practices' Gold-level
> `security_review` criterion asks for -- proof that someone actually sat down and
> checked the project's security posture against its own stated design, not just
> that a design exists. [`docs/assurance-case.md`](assurance-case.md) is the
> **argument** (what could go wrong, what stops it); this file is the **record** that
> the argument was checked against the real repository on a specific date.

## Scope

Same scope as [`docs/assurance-case.md`](assurance-case.md): `packages/cli`,
`packages/plugin`, and the `templates/` payload as they ship from this
repository. The security boundary reviewed is the one that document's trust-
boundary table describes -- CLI `argv` into the process, an adopted project's
files into the survey/grader code, fresh mode's emitted project into
`pnpm install`, and the CI `pack`/`publish` job boundary.

## 2026-09 review

**Method.** A manual design review against
[`docs/assurance-case.md`](assurance-case.md)'s threat model and trust-boundary
table, cross-checked against three independent automated signals covering
different failure classes:

- **GitHub CodeQL** (default setup, every push and PR) -- common vulnerability
  patterns (injection, unsafe deserialization, path handling) in the CLI's own
  TypeScript.
- **OpenSSF Scorecard** (`scorecard.yml`, weekly) -- supply-chain and repository
  hygiene (pinned dependencies, branch protection, token permissions).
- **Property-based dynamic analysis** (fast-check, `pnpm test`, every push, PR,
  and pre-release `pack` job) -- see "Dynamic analysis" below. This is new since
  the Silver-level assurance case was written; the review below reflects it.

**Findings and disposition.**

| Area                                                | Finding                                                                                                                                                                                                                                                                                                                                                                                                          | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CWE-22 (path traversal) surfaces                    | `emitTemplate`'s per-file target path is derived from `templates/core`'s own tree plus token substitution, never from unvalidated external input directly.                                                                                                                                                                                                                                                       | Confirmed safe: the only externally influenced input reaching a path join (`--pack`, `--name`) is allowlist-validated in `parseArgs` before any filesystem access (see `docs/assurance-case.md`'s CWE-22 row). Added an explicit `node:assert` invariant at the `emitTemplate` boundary asserting every resolved target path stays inside `targetDir`, so a future regression fails loudly in CI rather than silently escaping.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Adopt mode's write scope                            | Adopt mode writes only under `.groundwork/`: `inventory.json`, `adoption-report.md` and the inert staged copies.                                                                                                                                                                                                                                                                                                 | Confirmed by `adopt.e2e.test.ts` and additionally checked by a runtime assertion (`assertAdoptWriteScope`, defined in `write-scope.ts` and re-exported from `main.ts`) at every adopt-mode write call site, before the write.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| JSONC string-boundary handling                      | The fuzzer found a real defect: `stripJsoncNoise`'s trailing-comma cleanup ran as a blind regex outside the function's own string-tracking scan, so a JSON key or value literally containing `,}`/`,]` could be corrupted.                                                                                                                                                                                       | **Fixed**: the trailing-comma removal now happens inside the same character scan that tracks string boundaries. `jsonc.property.test.ts`'s round-trip property now holds for trailing-comma handling with no exclusion; the only filters left are unrelated: one drops `-0` values and one (`isNonEmptyContainer`) shapes the JSONC-variant generator.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `mergePackageScripts` inherited-property read       | The fuzzer found a real defect: `scripts[name]` read via bracket access resolved an inherited `Object.prototype` member (`toString`, `constructor`, ...) for a script name that was never actually set on `existing`, reporting a false collision.                                                                                                                                                               | **Fixed**: presence is now checked with `Object.hasOwn` before the value is read, per `.claude/rules/src.md`'s own convention.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Prototype-pollution-shaped write in `merge-json.ts` | While fixing the finding above, `code-implementer` flagged a related, narrower issue: `mergePackageScripts`/`mergeSettingsTopLevel`/`mergeSettingsHooks` all write via `record[key] = value` with no rejection of `key === "__proto__"`. For `mergeSettingsTopLevel` specifically, a fragment naming `__proto__` with an object value would repoint `settings`'s prototype rather than merely dropping a script. | **Mitigated** ([#48](https://github.com/monte3l/m3l-groundwork/issues/48), [#97](https://github.com/monte3l/m3l-groundwork/issues/97)): `mergeSettingsTopLevel`, `mergeSettingsHooks` and `mergePackageScripts` throw, naming the key, when a fragment carries `__proto__`, `constructor` or `prototype` -- rejection rather than silent skipping, matching how the module already treats a hard collision. `mergeVerifySteps` writes no caller-named keys (ids are values), so it needed no guard. Before the fix, the assignment swapped the prototype of the (spread-copied) merge result and `JSON.stringify` then silently dropped the key; it did not pollute the global `Object.prototype`. Only `__proto__` is exploitable that way; `constructor` and `prototype` are rejected as defence in depth. Since #97 the same keys are also refused when the manifest is loaded: `loadPack` checks the keys of `wiring.settings` (hook event names), `wiring.settingsTopLevel` and `wiring.packageScripts` (the only wiring fields written as caller-named keys), so in fresh mode a bad pack is refused before any file is written (exit 1, `loadPack`'s own error), and in adopt mode before `.groundwork/` is touched or any manifest is staged. Adopt mode's CLI never calls the merge functions; `/customize` merges the staged manifest by hand, so its SKILL.md stops (changing nothing) if a staged manifest carries one of the three keys. **Remaining limit**: that last check is an instruction to a model, not code, and the project tree is untrusted -- it covers a manifest edited after staging, but nothing enforces it mechanically; the merge-time guards run only in fresh mode. `merge-json.test.ts` and `merge-json.property.test.ts` assert the throw for all three keys. |
| Token substitution completeness                     | A `__KEY__`-shaped token with no matching key is left untouched by design (`tokens.ts`'s own header comment). The fuzzer additionally found that a **known** key's placeholder can reappear after substitution when one key's replacement value happens to contain another key's `__KEY__` marker -- a real limitation of a single split/join pass over a fixed table, not a defect introduced by this review.   | Confirmed not a security issue: `applyTokens` only ever substitutes `templates/core`'s own literal content, never attacker-controlled input, so a residual placeholder is at worst a template-authoring bug `bootstrap.e2e.test.ts`'s real install would catch, never an injection vector. No runtime assertion was added for this (a correct one would need to describe a different, weaker invariant than "no known key remains" -- see `tokens.property.test.ts`'s own comment); left as a documented limitation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Build reproducibility                               | Two clean `pnpm build && pnpm pack` runs were compared byte-for-byte.                                                                                                                                                                                                                                                                                                                                            | Verified reproducible; see `pack.e2e.test.ts`'s reproducible-build case and `SECURITY.md`'s "Reproducing a release".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Scorecard's `Fuzzing` check                         | Still reports absent -- it looks specifically for OSS-Fuzz/ClusterFuzzLite integration or a recognized fuzzing harness, neither of which fits a CLI with no long-running network-facing service.                                                                                                                                                                                                                 | Accepted as a known Scorecard heuristic gap, not a live risk -- see `SECURITY.md`'s "Accepted OpenSSF Scorecard findings". The dynamic-analysis gap it was standing in for is now independently closed by the property-based suite below, which Scorecard's specific check doesn't recognize.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

No finding required a fix beyond the hardening already described above (the new
assertion and the reproducibility test case, both landed alongside this review).

## Dynamic analysis

`fast-check` property tests (files named `*.property.test.ts`) run inside
`pnpm test`, so on every push, every PR, and in `release.yml`'s `pack` job
before any release -- "before its release," per the Gold criterion's wording,
not a one-off manual run. They exercise the CLI's own parsers and boundary
logic (`jsonc.ts`, `tokens.ts`, `assets.ts`'s dotfile mapping, `merge-json.ts`)
against generated input across their full domain, and differentially fuzz
the harness grader's `frontmatter.ts` TypeScript implementation against its
emitted JavaScript twin (see `CLAUDE.md`'s "The harness grader has two
implementations that must not drift"). The toolchain grader is fuzzed the
same way: `toolchain-parity.property.test.ts` writes generated project trees
(each config file absent, a structured variant or fuzzed text) to a temporary
directory and asserts that `gradeToolchain` in `packages/cli/src/toolchain/`
and in `templates/core/bin/lib/toolchain-rules.mjs` return the same grade --
every finding, the structural and rubric tallies and the rubric score.
`rules.property.test.ts` adds a narrower check: every rule never throws and
degrades to `{checked:0}` rather than guessing on unparseable input.
`node:assert/strict` invariants at the trust boundaries named in
the table above run live wherever the guarded code path executes -- in these
property tests, in `pnpm test`'s example-based suite (`emit.test.ts` already
exercises `emitTemplate` directly), and in the e2e suite -- so a violation
fails the run rather than passing silently.

## Advisories in the pinned npm (release-tools lockfiles)

> [!NOTE]
> **Resolved on 2026-10-11 and 2026-10-12.** Both release-tools lockfiles (this
> repository's `tools/release/` and the `publishing` pack's shipped copy) no
> longer install the npm CLI. The release job stages through `libnpmpublish`
> (`bin/npm-stage-publish.mjs`), an ordinary dependency whose tree has none of
> these advisories: `npm audit` reports 0, brace-expansion resolves to 5.0.12,
> ip-address to 10.7.3 and http-cache-semantics to 4.3.0, and undici and
> postcss-selector-parser are not in the tree. The 24 alerts below closed with
> those two changes. The text that follows is the analysis that led to the
> swap, kept as history.

**First written 2026-10-01, updated 2026-10-11.** Dependabot has 24 open alerts
in the release-tools lockfiles, 12 in `tools/release/package-lock.json`
and the same 12 in
`templates/packs/publishing/files/tools/release/package-lock.json` (the
copy the `publishing` pack ships to users). All 24 are `inBundle` dependencies
inside the pinned `npm` package (12.2.0 in both lockfiles, read from each
lockfile's `node_modules/npm` entry; this repository's own lockfile moved from
11.20.0 in #165, the pack's in #122). The first 10 advisories (20 alerts: undici, ip-address, brace-expansion) were
published 2026-09-28 and 2026-09-29, and their alerts opened 2026-09-29 and
2026-10-01; the last two rows of the table, added
2026-10-08, are `http-cache-semantics` (published 2026-09-18, alert opened
2026-10-03) and `postcss-selector-parser` (published 2026-10-05). A separate
alert in the docs deploy tooling has its own section below. The one open
code-scanning alert, OpenSSF Scorecard `Vulnerabilities` (#9, no file), lists 12
of these advisories by id and has no other cause, so it closes only when they do.

| Advisory            | Package                       | Severity | Vulnerable range     | Patched                                                                                                                                                                               | Reachable from our commands?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------- | ----------------------------- | -------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GHSA-3wwx-pv8p-q78v | undici 6.28.0                 | medium   | >= 6.25.0, < 6.28.1  | 6.28.1                                                                                                                                                                                | No. undici is only required by node-gyp's header-download step, which runs only for install scripts; we install with `--ignore-scripts`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| GHSA-rfgv-xxqx-mfg5 | undici 6.28.0                 | high     | >= 6.7.0, < 6.28.1   | 6.28.1                                                                                                                                                                                | No. Same evidence as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GHSA-r53p-7pc4-xj5r | undici 6.28.0                 | low      | < 6.28.1             | 6.28.1                                                                                                                                                                                | No. Same evidence as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GHSA-2vr4-cq9g-pvrc | ip-address 10.5.0             | medium   | >= 10.2.0, <= 10.5.0 | 10.5.1                                                                                                                                                                                | No. ip-address is only required through socks-proxy-agent, which needs a configured proxy; CI configures none.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GHSA-rpw4-54j3-4h4q | ip-address 10.5.0             | medium   | <= 10.5.0            | 10.5.1                                                                                                                                                                                | No. Same evidence as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GHSA-h3mg-xc3c-68pw | ip-address 10.5.0             | medium   | <= 10.7.0            | 10.7.1                                                                                                                                                                                | No. Same evidence as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GHSA-j6r3-76f7-8jcv | ip-address 10.5.0             | medium   | <= 10.7.0            | 10.7.1                                                                                                                                                                                | No. Same evidence as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GHSA-6j4f-fj2g-mc7p | brace-expansion 5.0.9         | high     | >= 4.0.0, < 5.0.10   | 5.0.10                                                                                                                                                                                | No reach found. brace-expansion is required only by minimatch. The release flow gives `npm stage publish` a tarball that the `pack` job already built through pnpm, so npm is not asked to glob our `files`. Other minimatch callers in the pinned npm that the commands could reach: Arborist (`npm ci --ignore-scripts`; patterns come from our own lockfile and package.json) and tuf-js under sigstore (`npm stage publish --provenance`; its delegation patterns come from signed registry metadata). Neither is known to take an attacker-controlled pattern. |
| GHSA-qhr7-859c-m2p7 | brace-expansion 5.0.9         | high     | >= 4.0.0, < 5.0.11   | 5.0.11                                                                                                                                                                                | No. Same evidence as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GHSA-q2hr-2g5m-vwhr | brace-expansion 5.0.9         | medium   | >= 4.0.0, < 5.0.12   | 5.0.12                                                                                                                                                                                | No. Same evidence as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GHSA-ch52-4w7c-c8xp | http-cache-semantics 4.2.0    | high     | <= 4.2.0             | none (4.3.0 is outside the range but does not change `max-stale` handling; upstream closed the report as not planned, and the advisory is disputed in github/advisory-database#10139) | No. It is required only by make-fetch-happen, npm's registry client, which builds its cache policy with `shared: false` (npm 12.2.0 and 11.20.0), so the shared-cache path the advisory describes is never taken. Upstream's maintainer also closed the report as not planned (kornelski/http-cache-semantics#56).                                                                                                                                                                                                                                                  |
| GHSA-rj75-hqrm-r3gf | postcss-selector-parser 7.1.4 | medium   | < 7.1.6              | 7.1.6                                                                                                                                                                                 | No. It is required only by @npmcli/query. Arborist loads it eagerly, but only `npm query` and `npm sbom` call the parser; the release flow runs neither, and no selector comes from outside.                                                                                                                                                                                                                                                                                                                                                                        |

The commands the release flow runs against npm are `npm ci --ignore-scripts`
(installing the pinned npm), `npm stage publish <tarball> --provenance` (through
`bin/npm-stage-publish.mjs`) and `npm stage list`. The tarball is packed earlier,
in the `pack` job, by `pnpm pack`; npm never packs it.

**Why this cannot be fixed in the repo.** The vulnerable copies are bundled
inside the npm tarball (`inBundle` in the lockfile). npm's `overrides` and
`npm audit fix` do not change bundled dependencies, so there is no lockfile
edit that moves them.

**What was ruled out.**

| Option                            | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overrides` / `npm audit fix`     | Cannot change bundled dependencies.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| A newer npm                       | `npm pack` of npm 11.20.0, 11.21.0 and 12.2.0 (the `latest` tag on 2026-10-01) shows the same bundled versions in every one: undici 6.28.0, ip-address 10.5.0, brace-expansion 5.0.9. On 2026-10-08 `latest` is still 12.2.0 (published 2026-09-30), and both lockfiles list postcss-selector-parser 7.1.4 and http-cache-semantics 4.2.0 as bundled. make-fetch-happen's range (`^4.1.1`) would accept http-cache-semantics 4.3.0 (published 2026-10-04, outside the advisory's range but not a fix for its behaviour) and postcss-selector-parser 7.1.6 exists, but a bundled copy only changes with a new npm release.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Node's own npm                    | Node 24.21.0 (2026-09-07) bundles npm 11.19.0, which bundles undici 6.27.0, ip-address 10.2.0 and brace-expansion 5.0.7. All three are inside the vulnerable ranges (read from the `npm pack` tarball on 2026-10-01).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| An npm older than 11.20.0         | `npm stage publish` needs npm >= 11.15.0, so there is no older npm to fall back to.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| An upstream npm fix in progress   | Since the advisories were published (2026-09-28) the only commits on npm/cli's default branch are the 12.2.0 release and an unrelated `dist-tag` OIDC feature; none bumps these three packages. An open PR from 2026-08-11 (npm/cli#9866, a node-gyp bump) exists; whether it would change the bundled undici was not established. Checked through the GitHub API on 2026-10-01, default branch and open-PR search only, so it is not exhaustive. On 2026-10-08 the fix existed upstream but was unmerged and unreleased: npm/cli#10088 (against `latest`) and its backport #10089 (against `release/v11`), both created 2026-10-06, target brace-expansion 5.0.12, ip-address 10.7.2, postcss-selector-parser 7.1.6, undici 6.29.0 and http-cache-semantics 4.3.0 and report `npm audit --omit=dev` clean. The newest npm releases are still 12.2.0 and 11.21.0, which bundle the same versions as 11.20.0 for all five packages (re-checked on 2026-10-11: `latest` is 12.2.0, `npm pack npm@12.2.0` still bundles undici 6.28.0, ip-address 10.5.0, brace-expansion 5.0.9, postcss-selector-parser 7.1.4 and http-cache-semantics 4.2.0, and #10088, #10089 and #10060 were still open). Both PRs merged on 2026-10-14 (#10089 at 19:01 UTC, #10088 at 19:02 UTC), and npm 11.21.1 (published 2026-10-15) is the first release that carries them: `npm pack npm@11.21.1` bundles undici 6.29.0, ip-address 10.7.2, brace-expansion 5.0.12, postcss-selector-parser 7.1.6 and http-cache-semantics 4.3.0. The `latest` tag is still 12.2.0, which does not (registry checked 2026-10-15), so the fix has not reached `latest` yet. The open release PR npm/cli#10060 (12.2.1, release-please) carries only the #9941 bug fix and none of the five bumps (inspected 2026-10-08). |
| pnpm, Yarn or Bun for the publish | npm's trusted-publishing docs name the npm CLI as the supported method; the others either lack OIDC publish or delegate to the npm CLI, and staged publishing is npm-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A direct `npm publish`            | Our trusted publisher allows staged publishing only, so this means giving up the staged 2FA gate, which [`releases.md`](../.claude/rules/releases.md) already considered and rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

**Decision (superseded).** While no npm release carried a fix, the alerts
were documented as accepted rather than dismissed. The swap above replaced that
decision: the bundled copies are gone, not excused. The pin to watch now is
`libnpmpublish` and `npm-registry-fetch` in each `release-tools` lockfile, which
Dependabot's npm entries cover, so a new advisory against their tree arrives as
an ordinary fix PR (and `overrides` work there, since nothing is bundled).

**What is verified, and what to re-read.** The OIDC-to-npm token exchange in
`bin/npm-stage-publish.mjs` is ported from npm's `lib/utils/oidc.js`. It was
first exercised against local fakes only; real releases have since passed its
acceptance check (the job prints a stage id, and the approved version carries
provenance): `npm view @monte3l/groundwork@1.8.2
dist.attestations.provenance.predicateType` returns
`https://slsa.dev/provenance/v1`, as it does for the 1.0.0 rc releases. It must
still be re-read against npm whenever trusted publishing changes upstream. The reachability analysis in the table above was read from
unpacked tarballs, not from running the code; it no longer matters for the
shipped workflows but explains why the alerts were not dismissed in the
meantime.

**The `finalize` job holds `contents: write` only.** It calls the shared
`release-publish.yml`, whose publishing job declares `contents: write` and nothing
else, and the caller job grants the same. `publish` already attested the
tarball and SBOM, so `finalize` only finds and publishes the draft, then
notifies `m3l-plugins`. It was not possible earlier: GitHub caps a called
workflow's permissions at the caller job's, and the older shared
`release-finalize.yml` declares `id-token: write` and `attestations: write`
statically on its job, so a caller granting less failed when the run started.
The fix was the split in `monte3l/.github`, a publish-only file with no
attestation step. No OIDC token is minted in it. Both of its jobs declare the
`release` environment, because that environment holds the release App's keys,
and so each waits for a required reviewer. The first makes an App token with
`contents: write` and `workflows: write` to publish the draft: GitHub refuses
that update without `workflows: write` when a workflow file changed on `main`
after the released commit, and `GITHUB_TOKEN` cannot have it. The second,
`notify`, makes one limited to `m3l-plugins`.
The standing condition: re-read this when `release-publish.yml` changes, since
a pin bump could widen what the shared job does or declares. Not exercised: the
next real release is the proof, and a dry run of the shared workflow is not
possible (it publishes a draft release).

## Advisory in the docs deploy tooling (deploy-tools lockfile)

**Dated 2026-10-08; fixed by an override, since dropped (see "The fix" below).
Closed 2026-12-15: the docs site, its deploy job and `tools/deploy/` were
removed (tracker: M3L-298), so the lockfile below no longer exists.** Dependabot
opened one alert in `tools/deploy/package-lock.json`, the lockfile that pinned
the wrangler the docs workflow's deploy job installed. That job held a
Cloudflare API token.

| Advisory            | Package      | Severity | Vulnerable range | Patched | Reachable from our commands?                                                                                                                                            |
| ------------------- | ------------ | -------- | ---------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GHSA-wq5f-xc86-pv6w | sharp 0.35.4 | high     | < 0.35.5         | 0.35.5  | No. sharp is never loaded by the docs deploy (an assets-only `wrangler deploy`); it is imported only by miniflare's local Images handlers. Evidence below; not a proof. |

The advisory is a memory-safety flaw in the librsvg library inside sharp's
prebuilt binaries, reachable when sharp decodes an SVG; the advisory warns of
possible remote code execution on glibc Linux, which is what `ubuntu-latest`
runs. It was published
2026-10-06 and the alert opened 2026-10-07. sharp arrives through
`wrangler 4.141.0` and `miniflare 5.20260925.0-alpha`, which requires exactly
0.35.4.

**Why it is not reachable.**

- In miniflare, sharp is imported only inside two local fetch handlers, the
  Images binding (`imagesLocalFetcher`) and `cf.image` (`cfImageLocalFetcher`),
  through a dynamic `import("sharp")` at the moment a request reaches them.
- The deploy is `wrangler deploy --config wrangler.jsonc` on an assets-only
  Worker: no Images binding, no `wrangler dev`, and no request handled locally
  (`.github/workflows/docs.yml`, `tools/deploy/wrangler.jsonc`).
- A dry run of that command (`wrangler deploy --dry-run`) with wrangler 4.141.0
  and the lockfile as it stood then (sharp 0.35.4), run on 2026-10-08 in a scratch directory with no
  credentials and with module-load hooks for both CommonJS and ESM, loaded
  miniflare, never resolved sharp, and reported "No bindings found". It ran
  on macOS and stops before the upload, so past that point only the source
  reading above covers the path.
- Nothing in the job gives sharp an SVG to decode: it uploads our own built
  static files.

**Why a version bump did not fix it.** Dependabot's security-update job failed
with `security_update_not_possible`. wrangler 4.148.0, which gets sharp through
miniflare 5.20261006.0-alpha, the latest releases on 2026-10-08, still resolves
sharp 0.35.4, because miniflare pins it exactly.

**The fix.** Unlike the npm-bundled packages above, sharp is an ordinary
dependency, so an `overrides` entry works. `tools/deploy/package.json`
overrode `sharp` to `^0.35.5` beside the existing `undici` entry, and the
lockfile resolves sharp 0.35.5 (with its platform packages and libvips 1.3.4)
while wrangler stays out of the fix (4.141.0 at that check; `tools/deploy/package.json` holds the current pin). Checked on 2026-10-08: every changed
integrity hash matches the registry, a clean `npm ci --ignore-scripts` succeeds,
`npm audit` in that directory reports no vulnerabilities, and the same
`wrangler deploy --dry-run` completes. The alert should close when Dependabot
next scans after the change merges.

**The `sharp` override is dropped (2026-11-27).** The condition was met:
the lockfile's miniflare 5.20261119.0-beta (wrangler 4.166.0) requires sharp
`0.35.5` exactly and resolves it. With the override removed the lockfile is
unchanged, a clean `npm ci --ignore-scripts` installs, `npm audit` reports
0 vulnerabilities and `wrangler deploy --dry-run` completes.

**The `undici` override is dropped (2026-11-27).** The condition was met:
the lockfile's miniflare 5.20261119.0-beta, `@cloudflare/workers-utils` 0.56.0
and wrangler 4.166.0 each require undici `7.30.2` exactly, and `npm ls undici`
shows one copy, 7.30.2. With the override removed (and `overrides` gone from
`tools/deploy/package.json`) the lockfile is unchanged, `npm audit` reports 0
vulnerabilities before and after, a clean `npm ci --ignore-scripts` installs and
`wrangler deploy --dry-run` completes. The same condition was in
`docs/cloudflare-docs.md` (removed since), which no longer listed an override.

**Decision.** Nothing is dismissed. The reachability analysis above stands
even with the fix: a change that adds an Images binding to `wrangler.jsonc`, or runs `wrangler dev`
in CI, changes the reachability answer and needs this entry revisited.

## Advisories in glob and minimatch (release-tools and root lockfiles)

**Dated 2026-11-05.** Dependabot opened five alerts against two advisories,
both published 2026-10-30 and fixed only in the new majors (no backport to the
lines in use).

| Advisory            | Package          | Severity | Vulnerable range    | Patched | Alerts                                                                         |
| ------------------- | ---------------- | -------- | ------------------- | ------- | ------------------------------------------------------------------------------ |
| GHSA-3g3m-2fjr-6pw4 | glob 13.0.6      | medium   | >= 9.0.0, <= 14.0.1 | 14.0.2  | #39 (`tools/release`), #37 (the `publishing` pack's copy)                      |
| GHSA-g3hv-75wg-m249 | minimatch 10.2.6 | medium   | >= 7.0.0, < 11.0.1  | 11.0.1  | #43 (`tools/release`), #42 (the pack's copy), #41 (`pnpm-lock.yaml`, dev-only) |

**Reachability.** No for all five. In both release-tools lockfiles glob arrives
through `cacache` (via `make-fetch-happen`), which calls it only in `rm` and
`verify`; the release flow stages a tarball and never clears or verifies an
npm cache, and no pattern or abort signal comes from outside. In
`pnpm-lock.yaml` minimatch is dev tooling (ESLint and typescript-eslint) fed
our own config; nothing ships in the CLI tarball.

**Fixed: release-tools (#37, #39, #42, #43).** Every parent is at its latest
release, so no in-range bump exists. Both `package.json` files now carry
`overrides` for `glob ^14.0.3` and `minimatch ^11.0.4` (an override works here
because nothing is bundled). cacache passes only `silent`, `nosort`, `follow`
and `nodir` to glob, all still accepted by glob 14. Checked on 2026-11-05: a
clean `npm ci --ignore-scripts` installs, `npm audit` reports 0 in both
directories, and `cacache.verify` and `rm.all` run against a temporary cache.
**The overrides are dropped (2026-11-27).** The condition, `cacache`
requiring glob >= 14.0.2, was met by cacache 21.0.2 (glob `^14.0.3`, reached
through make-fetch-happen's `cacache ^21.0.0`). Removing the overrides alone
was not enough: `npm audit` then reported five alerts, because
`@npmcli/package-json` 8.0.0 and `@tufjs/models` 5.0.2 (through `tuf-js`) also
carried glob 13 and minimatch 10. Their latest releases (8.0.1 and 5.0.3)
require glob `^14.0.3` and minimatch `^11.0.9`, so both lockfiles were
refreshed with `npm update cacache @npmcli/package-json @tufjs/models tuf-js`.
Both now resolve cacache 21.0.2, glob 14.0.3 and minimatch 11.0.9, a clean
`npm ci --ignore-scripts` installs, and `npm audit` reports 0 in both
directories. The next advisory against this tree arrives as an ordinary
Dependabot fix PR.

**Fixed: root lockfile (#41), 2026-11-14.** `pnpm-workspace.yaml` carries an
override to `minimatch ^11.0.1`. On 2026-11-05 it could not be used:
minimatch 11 removes `makeRe`, and `eslint-plugin-import-x` 4.17.1 imports it
at module load, so the plugin stopped loading and `pnpm lint` broke. 4.18
accepts minimatch 11, and `package.json` now requires it. Checked on
2026-11-30: no patched 10.x exists (10.2.6 is the last 10.x), and the only
package still asking for 10.x is `eslint-plugin-tsdoc` 0.5.4, the latest, which
pins `@typescript-eslint/utils ~8.56` and so `typescript-estree` 8.56.1. ESLint
and `typescript-estree` 8.74.0 or later already use `^11`. The override comes
out once `eslint-plugin-tsdoc` moves off `~8.56`. The baseline `templates/core`
carries the same override (see `.claude/rules/baseline-core.md`), so a new
project does not lock the vulnerable version.

## Advisories in glob 14 (release-tools lockfiles)

**Dated 2026-12-31.** The OSV scan opened eight alerts against four advisories,
published 2026-12-30 and 2026-12-31. Each one is raised for `tools/release` and
for the `publishing` pack's copy.

| Advisory            | Package     | Severity | Patched in 14.x | Patched in 15.x | Alerts   |
| ------------------- | ----------- | -------- | --------------- | --------------- | -------- |
| GHSA-hp5p-9wvv-f553 | glob 14.0.7 | medium   | 14.0.8          | 15.0.1          | #45, #44 |
| GHSA-c2rc-mfgr-7g6v | glob 14.0.7 | medium   | 14.0.9          | 15.0.3          | #43, #42 |
| GHSA-ph72-6qx5-m2gq | glob 14.0.7 | medium   | none            | 15.0.5          | #41, #40 |
| GHSA-w4g8-mp59-hhc3 | glob 14.0.7 | low      | none            | 15.0.14         | #39, #38 |

**Reachability.** No. All four concern glob's `ignore` handling, and neither
package that uses glob here passes `ignore`. `cacache` calls it only in `rm` and
`verify`, and `@npmcli/package-json` only in normalization steps that the
staging path does not run.

**Fixed with an override.** `cacache` 21.0.2 and `@npmcli/package-json` 8.0.1
are the latest releases and still ask for glob `^14.0.3`, so no in-range bump
fixes all four. Both `package.json` files carry an override to `glob ^15.0.14`,
and both lockfiles resolve 15.0.20. glob 15 removes the stream functions, which
neither package calls. Checked on 2026-12-31: a clean `npm ci --ignore-scripts`
installs in `tools/release`, and `npm audit` reports 0 in both directories.
`cacache.verify`, `rm.all`, `@npmcli/package-json`'s `prepare` and a staged
publish to a local stub registry gave equivalent results on 14.0.7 and 15.0.20.
Drop the override once both packages require glob 15.0.14 or later.

## Next review

Done at GA (leaving the `rc` prerelease series, 2026-10-14): `pnpm audit` and
the `tools/release` and `tools/deploy` lockfile audits report no advisories,
and there are no open Dependabot or code-scanning alerts. Next due within 5
years of this review. The open
advisories above are not on that clock: they are re-checked on the day of each
release.

Every advisory recorded in this document is also accounted for, as not
affecting the published package, in
[`m3l-groundwork.openvex.json`](m3l-groundwork.openvex.json).

---

Performed and signed off by: **Enrico Lionello, 2026-09-26** -- confirmed the manual review above (the threat model, trust-boundary checks, and findings table) was actually carried out against the real repository, not only drafted.

**Revision note, 2026-10-10:** this document was corrected against the code at `main` abd7753 following a docs-vs-code parity audit. Corrected facts: the `assertAdoptWriteScope` call-site count (five, four before the write and one after) and the JSONC round-trip property's remaining `-0` filter. The 2026-09-26 sign-off above covers the text as it stood then and has not been re-signed.
