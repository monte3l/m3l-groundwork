# Security assurance case

> **In plain terms:** this document explains, in detail, why this project
> is reasonably safe to use. It lists what could go wrong (a hostile
> command-line input, a compromised dependency, a tampered release), and
> for each one, what specifically stops it (input validation, pinned
> dependencies, signed releases). Most readers don't need the rest of this
> page -- it exists for anyone auditing the project's security posture in
> depth, such as for the OpenSSF Best Practices badge this document
> supports.

This is m3l-groundwork's security assurance case, as required by the
OpenSSF Best Practices badge's Silver-level `assurance_case` criterion. It
follows the structure the badge project itself points to (NIST IR 7608's
definition, and the badge project's own assurance case as a worked
example): a threat model, the trust boundaries it implies, an argument that
secure-design principles were applied, and an argument that common
implementation weaknesses were countered.

This document is about the tool (`packages/cli`, `packages/plugin`, and
their `templates/` payload) as it ships from this repository. It does not
cover the security of a project this tool bootstraps or adopts -- that
project's own choices are its owner's responsibility, as `SECURITY.md`
states.

## Threat model

**Assets:**

- The user's target directory -- the thing fresh mode writes into and
  adopt mode reads.
- The published npm tarball (`@monte3l/groundwork`) and its supply chain --
  the lockfile, the GitHub Actions that build and publish it, the npm
  trusted-publishing OIDC exchange.
- Secrets and access: there are no repository secrets.
  `RELEASE_APP_CLIENT_ID`/`RELEASE_APP_PRIVATE_KEY` (the release GitHub App)
  are secrets of the `release` environment, limited to `main`.
  `JANITOR_APP_CLIENT_ID`/`JANITOR_APP_PRIVATE_KEY` (the environment-cleanup
  GitHub App, see [`docs/environment-janitor.md`](environment-janitor.md))
  are secrets of the `env-janitor` environment, limited to `main`.
  `SLACK_ALERTS_WEBHOOK_URL` (the failure notice) belongs to the `slack-alerts`
  environment, limited to `main`.
  `DEPENDABOT_APP_CLIENT_ID`/`DEPENDABOT_APP_PRIVATE_KEY` (the Dependabot
  auto-merge GitHub App) are organization Dependabot secrets, which only a run
  that Dependabot starts can read. `GITLEAKS_LICENSE` is an organization secret
  still shared with this repository. No workflow here uses it any more, but
  until it is deleted, anyone with write access can read it from a workflow on
  a branch, before any review. The full list is in `SECURITY.md`,
  "Inventory". Also in scope: the `main`
  branch ruleset and the `release` environment's approval gate.
- The maintainer's development machine and GPG signing key.

**Actors and threats considered:**

- A malicious or careless contributor to a `templates/packs/` pack or
  `templates/core/` itself, whose payload later runs on every future
  bootstrapped project.
- A compromised upstream dependency or GitHub Action used while building,
  testing, or releasing this repo.
- An adopted project's own files, treated as untrusted input to the survey
  and grading code (a project's `eslint.config.js`, `vitest.config.ts`, or
  `lefthook.yml` could contain anything).
- A hostile or malformed CLI invocation (`argv`), since the CLI runs
  unsandboxed on the invoking machine.
- Someone attempting to install a tampered release (a supply-chain
  substitution attack against the npm package itself).

**Explicitly out of scope:** vulnerabilities in a bootstrapped project's own
chosen dependencies (see `SECURITY.md`, "What this is not"), and attacks
that require the CLI's own dependency tree to be compromised via a runtime
dependency -- there isn't one (`packages/cli/package.json`'s
`dependencies` is `{}`).

## Trust boundaries

| Boundary                                                       | Trusted side                                                                                                      | Untrusted / lower-trust side                                                                                                                                                                                        | Enforcement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI `argv` → the process                                       | The CLI's own parsing logic                                                                                       | Anything the invoker typed                                                                                                                                                                                          | `main.ts`'s `parseArgs`/`tokenizeArgv` validate shape before any filesystem access; unknown flags and malformed values throw `CliUsageError` (exit 2), never silently proceed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `templates/` and the plugin payload → the emitted project      | This repository's own tree, reviewed via PR                                                                       | N/A -- this side is always trusted; it ships from this repo                                                                                                                                                         | `assets.ts`'s `resolveAsset` locates it by a positive marker (a `pnpm-workspace.yaml` plus this repo's own `package.json` name three directories up), never by an unscoped walk that could resolve into a different, attacker-controlled tree.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| An adopted project's files → the survey/grader code            | This repo's collector and grader code                                                                             | The target project's own `eslint.config.js`, `vitest.config.ts`, `lefthook.yml`, source tree                                                                                                                        | Every collector reads facts only, never infers or executes; project code is **never run**.[^survey-scrape]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--add-pack` → an existing project's tree                      | `add-pack.ts`'s scope guard and staging                                                                           | The project's files, including everything already under `.groundwork/`                                                                                                                                              | Every planned path is checked lexically to sit under `.groundwork/add-pack/` (`assertAddPackWriteScope`) and `.groundwork`, `.groundwork/add-pack` and each `.groundwork/add-pack/<name>` are `lstat`-refused if a symlink, all before the first write. Each pack is written to a work directory and swapped in by rename. Beyond `.groundwork/add-pack/<name>/`, the run creates only `.groundwork/` and `.groundwork/add-pack/` when they are absent; nothing else in the project or `.groundwork/` is created, changed or removed.                                                                                                                                                                                                                                                                                                          |
| `--register-pack` → an existing project's tree                 | `register-pack.ts`'s scope guard and atomic ledger write                                                          | The project's files, including the pack files it hashes and everything else under `.groundwork/`                                                                                                                    | Every planned path is checked lexically to be the ledger or its temporary sibling (`assertRegisterPackWriteScope`), and `.groundwork`, the ledger and the sibling are refused if a symlink or the wrong kind, all before the first write. An existing ledger that is not valid stops the run without rewriting it, and a pack file that is a symlink or unreadable stops it before anything is written. The ledger is written to the sibling and renamed into place; nothing else in the project or `.groundwork/` is created, changed or removed, beyond `.groundwork/` itself when it is absent.                                                                                                                                                                                                                                             |
| `--update` → an existing project's tree                        | `update.ts`'s scope guard and staging                                                                             | The project's files, including the lock, `base/` and everything else under `.groundwork/`                                                                                                                           | Every planned path is checked lexically to sit under `.groundwork/update/` (`assertUpdateWriteScope`), and `.groundwork` and `.groundwork/update` are `lstat`-refused if a symlink or not a directory, all before the first write. The whole directory is written to a work directory and swapped in by rename, `plan.json` last, with a `sha256` for every staged file. Text merges run `git merge-file` on temporary copies under the system temp directory, never in the project. The CLI creates `.groundwork/update/` and nothing else; the project's own files, the lock and `base/` are never changed.                                                                                                                                                                                                                                  |
| `/customize add-pack` → an existing project's tree             | The staged copy, once its bytes match `plan.json`'s hashes                                                        | The project's files, the staged copy before it is verified, and an existing `.groundwork/installed-packs.json`                                                                                                      | A skill procedure (`add-pack.md`, `pack-install.md`), so a model following it holds the line, not code; `customize-skill-add-pack.test.ts` pins its text. It checks every staged file and `pack.json.staged` against `plan.json`'s `sha256` hashes and refuses prototype-sensitive wiring keys before it reads anything else, and writes no project file before the user confirms the pack. It re-compares every target path at install time and asks about any file changed since staging, never installing over it unasked. It checks an existing ledger before its first question and stops rather than overwrite one it cannot parse; it writes the ledger by merging into it. It deletes only `.groundwork/add-pack/<name>/` of each pack it installed, and `.groundwork/add-pack/` once that is empty; a skipped pack keeps its staging. |
| `/customize update` → an existing project's tree               | The staged update, once its bytes match `plan.json`'s hashes                                                      | The project's files, the staged update before it is verified, the lock and `base/`                                                                                                                                  | A skill procedure (`update.md`, `pack-install.md`), so a model following it holds the line, not code; `customize-skill-update.test.ts` pins its text. It checks every staged file against `plan.json`'s hashes and the lock against `plan.base.lockSha256`, refuses a version-skewed plan, re-hashes each target and demotes a changed one to review, and stops when any path it would touch is dirty. It writes nothing before the user confirms, works on its own branch, never writes a file that still holds conflict markers, refreshes the skill copy last and never pushes.                                                                                                                                                                                                                                                             |
| Fresh mode's own emitted project → `pnpm install`              | This repo's `git.ts`                                                                                              | The npm registry and whatever the new project's `package.json` names                                                                                                                                                | `execFileSync` with an argv array, never a shell string -- no command injection surface from a project name or path. This is the CLI's only network egress.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| CI `pack`/`publish` jobs → npm / GitHub                        | `release.yml`'s job boundaries                                                                                    | The OIDC token, the npm registry                                                                                                                                                                                    | `pack` (builds, tests, packs) holds no publish credential; only `publish` holds `id-token: write` among the release jobs. See `CLAUDE.md`'s "Releases".[^pack-publish]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `environments.yml` → the repository's environments/deployments | A dedicated, single-purpose GitHub App, installed on selected repositories only, with a token limited to this one | The App's `Administration: write`/`Deployments: write`/`Environments: read` token                                                                                                                                   | `bin/lib/environment-cleanup.mjs` is a pure planner; it never deletes a policy-**listed** environment, and an unlisted one with required reviewers or secrets is reported (`refused`), never deleted. See [`docs/environment-janitor.md`](environment-janitor.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `soak.yml` → the runner                                        | The workflow's own job, `contents: read`, no secrets                                                              | The published npm package or the release's packed tarball, three cloned public repositories, and the npm dependency tree each fresh project installs (lifecycle scripts run)                                        | Manual dispatch, or a call from `release.yml` with the run's own `release-assets` artifact; the version input reaches the script through the environment and is rejected unless it is a version or dist-tag, and a tarball must be one absolute `.tgz` whose manifest names `@monte3l/groundwork`; the script never writes the repository checkout (it works under the runner's temp directory), and the job holds no secrets to lose. Called from `release.yml`, its install scripts run in the release's own run, so `publish` checks the tarball and SBOM against the digests `pack` recorded before it attests them                                                                                                                                                                                                                        |
| `replay.yml` and `release.yml`'s `replay` → the runner         | The jobs' own `contents: read` token, no secrets                                                                  | The pinned snapshot repositories cloned from GitHub, the release downloaded from npm as the baseline, and every recorded release of this package, downloaded from npm and run to bootstrap the projects G3 upgrades | The snapshots are pinned by commit SHA (`bin/replay-snapshots.json`); the replay runs every CLI command and apply in a copy under the runner's temp directory and never writes the checkout; `scope` takes event data only through `env:`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

[^survey-scrape]:
    Config files are scraped by regex over comment-stripped
    text, not `require`d or evaluated. A scrape that can't tell the answer
    returns `{ checked: 0 }` rather than guessing.

[^pack-publish]:
    `publish` runs no repository code beyond the
    `libnpmpublish` staged-publish script (`bin/npm-stage-publish.mjs`), and
    installs with `--ignore-scripts`.

## Secure design principles applied (Saltzer & Schroeder)

- **Least privilege.** Every GitHub Actions workflow resets permissions to
  `{}` or `contents: read` at the top level and grants only what each job
  needs (`id-token: write` is held only by `release.yml`'s `publish` job (npm
  trusted publishing) and `scorecard.yml`'s job (OIDC to publish Scorecard
  results); see
  `CLAUDE.md`'s "Continuous integration"). One documented exception:
  `scorecard.yml` holds `read-all`, which OpenSSF Scorecard's own action
  requires to inspect the repository's branch-protection and permission
  settings, plus `security-events: write` to upload SARIF results.
- **Fail-safe defaults.** Adopt mode's default action is to write nothing
  but `.groundwork/` and a guarded, additive `/customize` copy; a fresh-mode
  run records what it installed (a lock, a base snapshot, a pack ledger) under
  `.groundwork/`, after refusing a symlinked `.groundwork` before any write; a
  fresh-mode collision with an existing directory is a hard error unless `--force` is
  passed explicitly, never a silent overwrite.
- **Economy of mechanism.** Zero runtime dependencies in `packages/cli`;
  token substitution is a plain string replace, not a template engine or
  interpreter; process execution is `execFileSync` with argv arrays, never
  a shell.
- **Complete mediation.** The `main` branch ruleset has an empty
  `bypass_actors` list -- every change, including the maintainer's own,
  passes through the same required checks and needs one approval from
  someone other than its author. For a patch or minor Dependabot update, the
  auto-merge App gives that approval. There is no standing bypass
  path for source or test writes on `main` either: `guard-hub-src-writes.mjs`
  and `guard-branch-isolation.mjs` enforce the
  [hub-and-spoke](glossary.md#hub-and-spoke) model with no opt-out, in every
  session that loads this repository's `.claude/settings.json` hooks (see the
  limits below).
- **Separation of privilege.** Publishing a release needs two independent
  approvals from the same person acting in two different capacities: the
  `release` GitHub environment's required-reviewer gate (before the git
  tag or GitHub Release exist), and npm's own 2FA-gated `npm stage approve`
  (before the staged version becomes installable). Neither step is
  automatable, by design on both sides.
- **Open design.** The whole toolchain, its CI, and this assurance case are
  public; no security property here depends on any part of the design
  staying secret.
- **Least common mechanism.** Fresh mode and adopt mode don't share a
  generic "write into the target directory" facility. Adopt mode's only
  writes are `.groundwork/inventory.json`, `.groundwork/adoption-report.md`,
  inert `.staged` copies under `.groundwork/baseline/`, and the staged pack
  files under `.groundwork/packs/` (inert `.staged` copies too, `pack.json`
  included). Both staging directories are written to a temp sibling and
  swapped in by rename, never half-written, and both refuse to run if
  `.groundwork` or a staging directory is a symlink. The one other write is
  a guarded, additive `/customize` copy -- there is no code path by
  which surveying an arbitrary, untrusted project can reach the same
  unrestricted file-writing fresh mode uses, so a defect in one mode's
  write logic can't leak into the other's trust domain.
- **Psychological acceptability.** The CLI makes no prompts and no
  interactive choices in Phase A -- "no prompts, no interactivity" is
  stated in `main.ts`'s own header -- so its behavior is predictable and
  scriptable; the one adaptive, judgment-requiring phase (`/customize`) is
  kept separate and always shows its reasoning (survey evidence, guidance
  sources) before acting.

## Common implementation weaknesses countered (CWE Top 25 -- relevant subset)

| CWE                                                        | Relevance                                                                                                                                                       | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CWE-22 (Path Traversal)                                    | `--pack <name>` reaches `join(root, name)` in `packs.ts`; `emitTemplate`'s per-file target path is derived from `templates/core`'s tree plus token substitution | Shape-validated against an allowlist pattern in `parseArgs` before any filesystem access, rejecting path separators, `..`, and absolute paths with a usage error (exit 2).[^cwe22] `emitTemplate` additionally asserts (`node:assert/strict`, checked live as the destination plan is built, before the first write -- the `assert.ok` runs on every `emitTemplate` call; `isPathContained` is unit-tested on its own, but no test makes the assertion itself throw) that every resolved target path stays inside `targetDir`, so a future regression fails loudly rather than escaping silently. This assertion is lexical (`resolve` plus a proper-prefix comparison) because its job is the token case; a symlinked component is refused by fresh mode's separate `lstat` pre-flight over every destination component and file before the first write, see "Residual risks" below. |
| CWE-78 (OS Command Injection)                              | The CLI shells out for `git init` and `pnpm install`                                                                                                            | `git.ts` uses `execFileSync` with argv arrays exclusively -- no `shell: true`, no string-interpolated command, anywhere in `packages/cli/src`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| CWE-94 (Code Injection)                                    | Templates and pack manifests are read and parsed                                                                                                                | No `eval`, `new Function`, or dynamic `require` of project- or template-supplied content anywhere in `packages/cli/src`; JSON/JSONC is parsed with a hand-written parser (`jsonc.ts`), never executed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| CWE-502 (Deserialization of Untrusted Data)                | An adopted project's JSON/JSONC config is read                                                                                                                  | Parsed as data only (`jsonc.ts`), never passed to a deserializer that reconstructs class instances or prototypes; a malformed file yields a typed parse error, never a crash that leaks internals.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| CWE-798 (Hardcoded Credentials)                            | Release automation touches real credentials                                                                                                                     | No credential is stored in the tool or in this repository's files, and npm publishing is OIDC trusted publishing (no npm token). The long-lived credentials CI reads, such as the GitHub App keys, are GitHub secrets, listed in `SECURITY.md`, "Inventory".[^cwe798]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| CWE-829 / CWE-1357 (Untrusted Component / Supply Chain)    | Every dependency and Action is a potential compromise vector                                                                                                    | Every GitHub Action is pinned by commit SHA (not a floating tag); `pnpm-lock.yaml` is committed; the Betterleaks archive `secret-scan.yml` downloads is checked against a pinned SHA-256; `dependency-review.yml` fails PRs on high-severity findings; releases carry npm provenance and a Sigstore build-provenance attestation (see `SECURITY.md`, "Verifying releases").                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| CWE-20 (Improper Input Validation)                         | General CLI argument handling                                                                                                                                   | `tokenizeArgv`/`parseArgs` reject any unrecognized flag, a missing value for a value-flag, and contradictory mode flags, all before any side effect. `--name` is additionally validated as a syntactically valid npm package name before it's substituted into the emitted `package.json`'s **content** -- see the CWE-22 row above for `--pack`'s path check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Memory-safety CWEs (buffer overflow, use-after-free, etc.) | N/A                                                                                                                                                             | The entire codebase is TypeScript compiled to JavaScript running on Node's managed runtime; there is no native code and no manual memory management.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Beyond this table's per-CWE mitigations, `fast-check` property tests generate
input across each parser's/boundary function's full domain (rather than
hand-picked cases) on every `pnpm test` run, catching a class of edge case
example-based tests miss. See [`docs/security-review.md`](security-review.md)
for the full write-up, and `SECURITY.md`'s "Dynamic analysis".

[^cwe22]:
    `loadPack` separately rejects any name that isn't a real
    `templates/packs/` directory; `--name` never reaches a filesystem
    `join()` call at all -- see the CWE-20 row for its own validation.

[^cwe798]:
    Secret scanning and push protection are also enabled on the
    repository, and `secret-scan.yml` (Betterleaks) runs the same class of
    check as a second, independently-configured scanner: on the commits of
    every PR and every push to `main`, and weekly over the full git history.
    `.claude/hooks/guard-secret-writes.mjs` additionally blocks a
    real-looking secret from being written to disk during agent-assisted
    development.

## Residual risks

- **The release job owns its OIDC-to-npm token exchange.** The publish step
  runs `bin/npm-stage-publish.mjs`, which calls `libnpmpublish` directly
  instead of the npm CLI and does the GitHub OIDC exchange itself, ported from
  npm's `lib/utils/oidc.js`. It fails closed on every error and never prints a
  token, but it must be re-checked against npm whenever trusted publishing
  changes upstream. Reason for the swap: `docs/security-review.md`.
- **A malicious pack or template contributor** is still mitigated only by
  code review, not by sandboxing -- `templates/core`/`templates/packs/`
  content is trusted because it's part of this reviewed repository, and
  that trust boundary is a deliberate design choice (see the table above),
  not an oversight. A compromised maintainer account remains the strongest
  attack this design doesn't fully counter; branch protection and required
  signed commits raise the cost but don't eliminate it.
- **`--add-pack`'s symlink guard has adopt mode's limits.** It is an
  `lstat` check made before the writes, so a component swapped for a symlink
  after the check is not covered, and `targetDir` itself and its ancestors
  are not checked. Its stale-work-dir sweep
  skips a `.<name>-*` work directory whose owner file names another running
  process (under a day old), so two concurrent runs staging the same pack no
  longer remove each other's work. What remains is the instant between a run
  creating its work directory and writing that file, and a directory left by
  an older CLI, which has no owner file and is swept as stale.
- **Adopted projects can contain arbitrarily hostile config files**; the
  survey/grader code is written defensively against that (never execute,
  always degrade to `{ checked: 0 }`/`undetermined` rather than guess), but
  a new collector added without following that pattern would reopen this
  risk -- see `.claude/rules/src.md`'s input-validation checklist, which
  this assurance case's CWE-20/22 rows both draw on.
- **Adopt mode's path containment is symlink-aware, but a check made before
  the writes.** `isPathContained` (`emit.ts`) and `assertAdoptWriteScope`
  (`write-scope.ts`) resolve each path with `realpathSync` on its longest
  existing prefix (`resolveRealPath` in `fs-guard.ts`) before comparing it with
  the root, and `assertAdoptWriteScope` builds its allowed roots on the real
  `targetDir`. A `.groundwork` or `.claude/skills` that is a symlink out of the
  project, a symlinked directory below either root, and a dangling link or loop
  on a destination path are all refused with an `AssertionError`. The
  survey's reads in `survey-harness.ts` apply the same test to each file and
  directory they read (see the survey entry below). Three limits remain. The
  per-destination `assert.ok` that `emitTemplate` makes while planning stays
  lexical on purpose: it exists to stop a token substituted into a path
  segment from walking out of the target, and a symlinked component is refused
  right after by fresh mode's `lstat` pre-flight, with a clearer message. The
  pre-run drift guard over the `/customize` install's planned paths
  (`assertAdoptPlannedScope`) is lexical too, since a symlinked `.claude` is a
  case the install answers by falling back to `.groundwork/customize/`; what the
  install then wrote is checked with the real-path form. And containment of a
  directory that is itself the root is taken as given by `isPathContained`
  (`isRealPathContained` takes a root built on a real base).
  The staging writers and the `/customize`
  skill copy (`plugin.ts`) add an `lstat`
  refusal on `.groundwork` and the staging directories (`fs-guard.ts`); the
  skill copy never writes through a symlinked or non-directory component
  under `.claude` and instead installs into `.groundwork/customize/`, and in
  adopt mode never removes or replaces an entry the project owns under
  `.claude/skills/customize/`. It replaces files, by an atomic rename of a staged copy (see "The
  skill install swaps file by file" below), only in the
  CLI-owned `.groundwork/customize/` and, in fresh mode under `--force`, in
  `.claude/skills/customize/`. There is,
  however, a time-of-check-to-time-of-use gap between those `lstat` and
  `realpathSync` checks and the later `rmSync` calls and writes: a local
  attacker able to swap a directory for a symlink in that window is outside
  the threat model this tool accepts, which assumes the project directory is
  not concurrently modified by a hostile local process.
- **Fresh mode's symlink check is a pre-flight, not an atomic guarantee.** Before
  the first write, fresh mode `lstat`s every directory component below the target
  and every existing destination file of the baseline and any `--pack` payload,
  and refuses (writing nothing) when one is a symlink or a non-directory where a
  directory is needed. The target directory itself and its ancestors stay
  unguarded: they are the path the user chose. So are the `.git` directory that
  `git init` creates and the `node_modules` the install step fills, which are not
  destinations of the baseline. As with the adopt-mode checks above,
  there is a time-of-check-to-time-of-use gap between this pre-flight and the
  writes, and a local attacker who can swap a component for a symlink in that
  window is outside the threat model.
- **The skill install swaps file by file, not the directory at once.** What
  it guarantees: no payload file is ever missing or partly written, at any
  step. Content goes to a temporary file in the same directory, is flushed
  with `fsync`, and is renamed over the destination, and `rename(2)` replaces
  an existing file atomically, so a reader finds no point at which it is
  missing ([rename(2)](https://man7.org/linux/man-pages/man2/rename.2.html);
  Node's `fs.renameSync` is that call, see
  [`fs.rename`](https://nodejs.org/docs/latest-v24.x/api/fs.html)). Every new
  file is staged, with a saved copy of each entry it will replace (a hard
  link to it, else a byte copy), before the first rename; a failure while
  staging has replaced nothing, and a failure on a rename puts every earlier
  file back by renaming its saved copy, byte-for-byte and with its mode. In
  adopt mode's project-owned `.claude/skills/customize/` each missing file is
  created by hard-linking its flushed temporary file, so it appears whole or
  not at all and an entry that appeared meanwhile makes the install fail
  without being touched. The replacing locations hold an exclusive
  `.install.lock`, so a second run is refused instead of rolling the first
  one back. What remains, stated exactly:
  - **The files change one after another, not together.** Between the first
    and the last rename (a few renames, `SKILL.md` last) a reader can see
    some files at the new version and others at the old one, each complete.
    Closing that needs an atomic exchange of two directories, which Node does
    not expose (no `renameat2` `RENAME_EXCHANGE`), and renaming a directory
    over a non-empty one fails (`ENOTEMPTY`), so a directory swap would
    reintroduce a window in which the skill is missing.
  - **A killed run (SIGKILL, power loss) mid-swap** leaves the same mixture,
    its `.install.lock` and its temporary files. Every file is still
    complete. A re-run refuses, naming the lock, rather than guess that the
    owner is gone; once the lock is deleted by hand it finishes the install
    and sweeps the leftovers. In the project-owned adopt location a killed
    run can leave a `.<name>.new-*.tmp` file, which nothing sweeps. The
    tests simulate a death by failing every later filesystem call, so no
    cleanup or undo runs; they do not kill a real process.
  - **Durability is per file.** Content is flushed before each rename, but
    the directory is not, so after a power loss a rename may be undone: each
    file is then the old or the new one, never empty. This follows from the flush-then-rename order, which the tests
    check; a power loss itself is not tested.
  - **Windows** (adopt mode only; fresh mode refuses it): libuv renames with
    `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)`
    ([`fs.c`](https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c)), and
    Microsoft does not document that replacement as atomic, or promise it
    succeeds while a reader holds the file open. The install fails closed in
    that case (that file is not replaced and the earlier ones are put back),
    but the "never missing" claim is made for POSIX only.
  - **A filesystem without hard links** (some network and removable
    filesystems) makes the additive adopt install fail closed with a message
    saying so, rather than fall back to a write that could be seen
    truncated. The replacing locations fall back to copying.
  - **A previous file that can be neither hard-linked nor read** refuses a
    replacing install before anything is replaced: it could not be put back.
  - Failures of the checks before the swap (the `lstat` pre-flight) keep the
    time-of-check-to-time-of-use limit described above.
- **The adopt survey follows a symlink that stays inside the project** (for
  example `survey-harness.ts` reading a skill's `SKILL.md` that links to
  another project file), but no longer one that leaves it: `survey-harness.ts`
  resolves each harness file and directory it reads, and a link whose real path
  is outside the project is recorded in `undetermined` and not read, so text
  from outside cannot reach `inventory.json` or the report. The other
  collectors under `survey/` still read through symlinks, and are read-only
  and limited to what they extract (frontmatter fields, manifest keys). A file
  the survey cannot read for lack of permission
  (`EACCES`/`EPERM`), or that vanished, loops or is a directory (`ENOENT`,
  `ELOOP`, `EISDIR`), is recorded in `undetermined` with its error code and
  the run continues; any other read error stops the run with the path and
  cause.
  An unreadable `.claude` directory (permission denied) still stops adopt mode
  in the `/customize` skill install, which reports the path and cause; making
  that install fall back to `.groundwork/customize/` is not done here.
  The harness and toolchain grades are computed from a separate read whose
  directory walks skip a directory they cannot list, so a file in such a
  directory is not graded even though the survey lists it as undetermined. In
  the harness grader a file that exists but cannot be read is graded as empty
  text (`readText(...) ?? ""`), so it is not reported as missing; only read
  errors on `settings.json` and `.mcp.json` are kept (`readJsoncLenient`). The
  toolchain grader's `readRaw`/`readSource` return `undefined` for such a file.
- **`merge-json.ts`'s merge functions write via plain `record[key] = value`**,
  a narrow CWE-1321-shaped gap found during the 2026-09 security review (see
  `docs/security-review.md`), now **mitigated**
  ([#48](https://github.com/monte3l/m3l-groundwork/issues/48),
  [#97](https://github.com/monte3l/m3l-groundwork/issues/97)): the merges
  and `loadPack` throw when a pack fragment carries `__proto__`,
  `constructor` or `prototype`, and `--add-pack` refuses an
  installed-packs ledger with an entry of that name before staging anything.
  The `/customize` skill's own repeat of the check stays as a backstop: it
  merges a staged manifest by hand, so that repeat is an instruction to a
  model, not code, but what it guards has already been refused by the CLI and
  bound by the staged files' hashes. A pack's own `pack.json`/`wiring`
  fragment is also inside this project's trusted-content boundary (see the
  table above).
- **The hub-and-spoke and branch guards run only where this repository's
  hooks load.** That is a local session started in the repository folder, or
  a cloud session with only this repository. A project's cloud threads and a
  cloud session with several repositories do not apply a repository's
  `.claude/settings.json` hooks
  ([settings in cloud sessions](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions)),
  so there hub-and-spoke is a rule with no guard. The groundwork plugin's copies
  of the guards load wherever the plugin is enabled
  ([hook locations](https://code.claude.com/docs/en/hooks#hook-locations)).
- **The hub-and-spoke and branch guards can be overridden by an installed
  Claude Code mod, or by managed settings.** A mod that handles `tool.check`
  can approve a call a project `PreToolUse` hook blocked, unless managed
  settings or a Team or Enterprise `/login` is in use (see the
  [permissions page](https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods),
  the [hooks guide](https://code.claude.com/docs/en/hooks-guide) and the
  [mods events reference](https://code.claude.com/docs/en/plugins/mods/events)).
  Nothing in this repository can detect an installed mod or a managed
  policy, so hub-and-spoke is a convention backed by a guard that raises the
  bar, not a proof; the review spokes and the `main` ruleset remain the
  backstop.
- **`/customize` (Phase B) runs as an LLM acting inside the user's own
  Claude Code session** with whatever tools that session has. Its
  guardrails (showing its evidence, confirming changes, staying inside the
  guidance skills' documented domains) are behavioral, not sandboxed --
  this is inherent to what Phase B is, and is disclosed in `SECURITY.md`'s
  "What you can and cannot expect" section.
