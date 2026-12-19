// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The pure checks behind `bin/replay.mjs`, the real-world replay: a candidate
 * CLI tarball is run against pinned snapshots of real projects, and each
 * function here turns what one run observed into findings. Nothing here
 * spawns a process or touches the disk; the runner gathers the evidence
 * (exit codes, file-tree hashes, the CLI's JSON and staged files) and passes
 * it in, so every property is testable on fixtures.
 *
 * The properties (G1 write scope, G2 refusal, crash and classification, G3
 * a clean upgrade from every recorded release, G4 lock and ledger truth, G5
 * no silent keep, G6 apply and recheck, G7 idempotence, G8 diff against the
 * published release) are described in CONTRIBUTING.md, "Real-world replay"; {@link SEVERITY} is the one source of
 * their severities. The model of `/customize update`'s apply and record
 * steps that G6 needs is in `replay-apply.mjs`, and G3's own checks are in
 * `replay-upgrade.mjs`.
 *
 * Only critical, blocking and high findings fail a run.
 */

/** Severity of each property. */
export const SEVERITY = Object.freeze({
  G1: "critical",
  G2: "blocking",
  G3: "blocking",
  G4: "high",
  G5: "high",
  G6: "high",
  G7: "other",
  G8: "info",
});

/** The severities that fail a run. */
const FAILING_SEVERITIES = Object.freeze(
  new Set(["critical", "blocking", "high"]),
);

/**
 * Origins (`--list-packs --json`'s `project.origin`) of a project that
 * `--check-update` and `--update` must accept. The other two,
 * `interrupted-adopt` and `unknown`, are refused by contract.
 */
export const UPDATABLE_ORIGINS = Object.freeze(
  new Set(["adopted", "bootstrapped"]),
);

/**
 * Plan actions that leave the project's file as it is when the staged
 * update is applied with its defaults.
 */
const LEAVES_FILE_ALONE = new Set(["keep", "skip", "current"]);

/** Lock statuses that record the owner's own choice to keep a file. */
const OWNER_CHOSE = new Set(["kept", "declined", "removed"]);

/**
 * Whether release `a` is newer than release `b`, comparing the numeric
 * `x.y.z` core only (a prerelease suffix is ignored).
 *
 * @example
 * isNewerVersion("1.8.0", "1.7.0"); // true
 */
export function isNewerVersion(a, b) {
  const parse = (v) =>
    String(v)
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const [pa, pb] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

/**
 * Makes one finding.
 *
 * @param {keyof typeof SEVERITY} property
 * @param {string} repo
 * @param {string} command
 * @param {string} message
 * @returns {{property: string, severity: string, repo: string, command: string, message: string}}
 */
export function finding(property, repo, command, message) {
  return { property, severity: SEVERITY[property], repo, command, message };
}

/**
 * The paths added, removed or changed between two file-tree snapshots, each
 * a `Map` (or plain object) of project path to content hash.
 *
 * @example
 * diffTrees({ a: "1" }, { a: "2", b: "3" }); // ["a", "b"]
 */
export function diffTrees(before, after) {
  const b = toMap(before);
  const a = toMap(after);
  const changed = new Set();
  for (const [path, hash] of b) if (a.get(path) !== hash) changed.add(path);
  for (const path of a.keys()) if (!b.has(path)) changed.add(path);
  return [...changed].sort();
}

function toMap(tree) {
  return tree instanceof Map ? tree : new Map(Object.entries(tree));
}

/**
 * Whether `path` lies inside one of `allowed`: an entry ending in `/` is a
 * directory prefix, any other entry is an exact path.
 */
export function isAllowedWrite(path, allowed) {
  return allowed.some((entry) =>
    entry.endsWith("/") ? path.startsWith(entry) : path === entry,
  );
}

/**
 * G1: every path a command changed lies inside its contract.
 *
 * @param {{repo: string, command: string, before: object, after: object, allowed: string[]}} run
 */
export function checkWriteScope({ repo, command, before, after, allowed }) {
  const outside = diffTrees(before, after).filter(
    (path) => !isAllowedWrite(path, allowed),
  );
  if (outside.length === 0) return [];
  return [
    finding(
      "G1",
      repo,
      command,
      `wrote outside its contract: ${outside.slice(0, 10).join(", ")}${
        outside.length > 10 ? ` and ${outside.length - 10} more` : ""
      }`,
    ),
  ];
}

/** A Node stack frame in stderr means a crash, whatever the exit code. */
const STACK_FRAME = /^\s+at .+[(:]\d+/m;

/**
 * G2: a command's exit code against what the project's origin allows.
 * `expected` lists the exit codes that mean success. A crash (exit 1, or a
 * stack trace) is always a finding; a refusal (exit 2) is one only when the
 * command must accept the project.
 *
 * @param {{repo: string, command: string, exitCode: number|null, stderr: string, expected: number[], mustAccept: boolean}} run
 */
export function checkOutcome({
  repo,
  command,
  exitCode,
  stderr,
  expected,
  mustAccept,
}) {
  const firstLine = (stderr ?? "").trim().split("\n")[0] ?? "";
  if (exitCode === null || STACK_FRAME.test(stderr ?? "")) {
    return [
      finding(
        "G2",
        repo,
        command,
        `crashed (exit ${exitCode ?? "signal"}): ${firstLine}`,
      ),
    ];
  }
  // Exit 1 is the CLI's runtime-failure code: never a success here.
  if (exitCode === 1 && !expected.includes(1)) {
    return [finding("G2", repo, command, `failed (exit 1): ${firstLine}`)];
  }
  if (expected.includes(exitCode)) return [];
  if (exitCode === 2 && !mustAccept) return [];
  return [
    finding(
      "G2",
      repo,
      command,
      `refused a project it must accept (exit ${exitCode}): ${firstLine}`,
    ),
  ];
}

/**
 * G2: every command classifies the project the same way. `origins` maps a
 * command to the origin it reported (`--list-packs`'s `project.origin`, the
 * plan's `origin`); a command that reported none is left out.
 *
 * @param {{repo: string, origins: Record<string, string|undefined>}} run
 */
export function checkClassification({ repo, origins }) {
  const seen = Object.entries(origins).filter(([, o]) => o !== undefined);
  const distinct = new Set(seen.map(([, o]) => o));
  if (distinct.size <= 1) return [];
  return [
    finding(
      "G2",
      repo,
      "classification",
      `commands disagree on the project: ${seen
        .map(([command, origin]) => `${command} says ${origin}`)
        .join(", ")}`,
    ),
  ];
}

/**
 * G4: every file the pack ledger (`installed-packs.json`) records for the
 * packs in `packs` matches the disk, and every file it lists as dropped is
 * absent. Only entries the run itself wrote can be held to the disk: an
 * older entry records what was installed then, and the owner may have
 * tailored the file since. A `null` hash records that the owner kept their
 * own copy, so it is not compared.
 *
 * @param {{repo: string, command: string, ledger: {packs?: Array<{name: string, files?: Array<{path: string, sha256: string|null}>, dropped?: Array<string|{path: string}>}>}, tree: object, packs: string[]}} run
 */
export function checkLedgerTruth({ repo, command, ledger, tree, packs }) {
  const disk = toMap(tree);
  const wanted = new Set(packs);
  const out = [];
  for (const name of wanted) {
    const entry = (ledger?.packs ?? []).find((p) => p.name === name);
    if (entry === undefined || (entry.files ?? []).length === 0)
      out.push(
        finding(
          "G4",
          repo,
          command,
          `${name} was registered, but the ledger ${entry === undefined ? "does not list it" : "lists no file for it"}`,
        ),
      );
  }
  for (const pack of ledger?.packs ?? []) {
    if (!wanted.has(pack.name)) continue;
    for (const file of pack.files ?? []) {
      if (file.sha256 === null) continue;
      const actual = disk.get(file.path);
      if (actual === undefined) {
        out.push(
          finding(
            "G4",
            repo,
            command,
            `ledger records ${pack.name}'s ${file.path}, which is not on disk`,
          ),
        );
      } else if (actual !== file.sha256) {
        out.push(
          finding(
            "G4",
            repo,
            command,
            `ledger hash of ${pack.name}'s ${file.path} does not match the disk`,
          ),
        );
      }
    }
    for (const dropped of pack.dropped ?? []) {
      const path = typeof dropped === "string" ? dropped : dropped?.path;
      if (path !== undefined && disk.has(path)) {
        out.push(
          finding(
            "G4",
            repo,
            command,
            `ledger lists ${pack.name}'s ${path} as dropped, but it is on disk`,
          ),
        );
      }
    }
  }
  return out;
}

/**
 * G4: the staged lock (`lock-next.json`) records no file as `installed`
 * that the project does not hold and the staged update leaves alone.
 *
 * A `rename` entry is filed under its old path and also plans its
 * `renamedTo` path, unless that path has a plan entry of its own.
 *
 * @param {{repo: string, command: string, lockNext: {files?: Array<{path: string, status: string}>}, plan: {files?: Array<{path: string, action: string, renamedTo?: string}>}, tree: object}} run
 */
export function checkLockTruth({ repo, command, lockNext, plan, tree }) {
  const disk = toMap(tree);
  const entries = plan?.files ?? [];
  const actions = new Map(entries.map((f) => [f.path, f.action]));
  for (const f of entries) {
    if (
      f.action === "rename" &&
      typeof f.renamedTo === "string" &&
      !actions.has(f.renamedTo)
    ) {
      actions.set(f.renamedTo, f.action);
    }
  }
  const out = [];
  for (const record of lockNext?.files ?? []) {
    if (record.status !== "installed" || disk.has(record.path)) continue;
    const action = actions.get(record.path);
    if (action === undefined || LEAVES_FILE_ALONE.has(action)) {
      out.push(
        finding(
          "G4",
          repo,
          command,
          `staged lock records ${record.path} as installed, but it is not on disk and the update ${
            action === undefined ? "does not plan it" : `plans ${action}`
          }`,
        ),
      );
    }
  }
  return out;
}

/**
 * Every content hash a recorded release shipped for each project path, from
 * the template history (`packages/cli/data/template-history.json`): core
 * files and every pack's files.
 *
 * @returns {Map<string, Map<string, string>>} path -> (sha256 -> first version)
 */
export function historyHashes(history) {
  const byPath = new Map();
  const add = (path, sha, version) => {
    let hashes = byPath.get(path);
    if (hashes === undefined) byPath.set(path, (hashes = new Map()));
    if (!hashes.has(sha)) hashes.set(sha, version);
  };
  // Oldest release first, so each hash maps to the first release that
  // shipped it whatever order the file lists them in.
  const releases = Object.entries(history?.versions ?? {}).sort(([a], [b]) =>
    isNewerVersion(a, b) ? 1 : isNewerVersion(b, a) ? -1 : 0,
  );
  for (const [version, entry] of releases) {
    for (const [path, sha] of Object.entries(entry.core ?? {}))
      add(path, sha, version);
    for (const pack of Object.values(entry.packs ?? {}))
      for (const [path, sha] of Object.entries(pack.files ?? {}))
        add(path, sha, version);
  }
  return byPath;
}

/**
 * G5: no upstream change is silently kept. A planned `keep` or `skip` of a
 * file whose content is a release's pristine copy, while upstream now ships
 * something else, is an update the owner never sees -- unless the lock
 * (status `kept`, `declined` or `removed`) or the pack ledger (a `null`
 * hash) records that the owner chose to keep it.
 *
 * @param {{repo: string, command: string, plan: {files?: Array<{path: string, action: string, reason?: string, oursSha256: string|null, theirsSha256: string|null}>}, history: object, lock?: {files?: Array<{path: string, status: string}>}, ledger?: {packs?: Array<{files?: Array<{path: string, sha256: string|null}>}>}}} run
 */
export function checkSilentKeeps({
  repo,
  command,
  plan,
  history,
  lock,
  ledger,
}) {
  const shipped = historyHashes(history);
  const ownerChose = new Set(
    (lock?.files ?? [])
      .filter((r) => OWNER_CHOSE.has(r.status))
      .map((r) => r.path),
  );
  for (const pack of ledger?.packs ?? [])
    for (const file of pack.files ?? [])
      if (file.sha256 === null) ownerChose.add(file.path);
  const out = [];
  for (const file of plan?.files ?? []) {
    if (file.action !== "keep" && file.action !== "skip") continue;
    if (file.oursSha256 == null || file.theirsSha256 == null) continue;
    if (file.oursSha256 === file.theirsSha256) continue;
    if (ownerChose.has(file.path)) continue;
    const release = shipped.get(file.path)?.get(file.oursSha256);
    if (release === undefined) continue;
    out.push(
      finding(
        "G5",
        repo,
        command,
        `${file.path} is release ${release}'s unchanged copy and upstream changed it, but the plan says ${file.action} ("${file.reason ?? ""}")`,
      ),
    );
  }
  return out;
}

/** Keys that change on every run and say nothing about the result. */
const VOLATILE_KEYS = new Set([
  "generatedAt",
  "installedAt",
  "updatedAt",
  "targetDir",
]);

/**
 * A copy of a CLI JSON document without its run-specific values, for
 * comparing two runs (G7) or two CLI versions (G8, which also drops
 * `cliVersion`).
 */
export function normalize(value, { dropVersion = false } = {}) {
  if (Array.isArray(value))
    return value.map((v) => normalize(v, { dropVersion }));
  if (value === null || typeof value !== "object") return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (VOLATILE_KEYS.has(key)) continue;
    if (dropVersion && key === "cliVersion") continue;
    out[key] = normalize(value[key], { dropVersion });
  }
  return out;
}

/**
 * G7: a second run of the same command reports the same result.
 *
 * @param {{repo: string, command: string, first: unknown, second: unknown}} run
 */
export function checkIdempotence({ repo, command, first, second }) {
  if (JSON.stringify(normalize(first)) === JSON.stringify(normalize(second)))
    return [];
  return [
    finding("G7", repo, command, "a second run reported a different result"),
  ];
}

/**
 * The per-file plan of an update or check-update document, as
 * `path -> "action (reason)"`.
 */
export function planLines(doc) {
  const lines = new Map();
  for (const file of doc?.files ?? [])
    lines.set(file.path, `${file.action} (${file.reason ?? ""})`);
  return lines;
}

/**
 * G8: where the candidate's per-file plan differs from the published
 * release's on the same project. Informational: each difference should be
 * explained by a change in the candidate.
 *
 * @param {{repo: string, command: string, candidate: object|undefined, baseline: object|undefined}} run
 */
export function diffAgainstBaseline({ repo, command, candidate, baseline }) {
  if (candidate === undefined || baseline === undefined) {
    if (candidate === baseline) return [];
    return [
      finding(
        "G8",
        repo,
        command,
        `only the ${candidate === undefined ? "baseline" : "candidate"} produced output`,
      ),
    ];
  }
  const c = planLines(candidate);
  const b = planLines(baseline);
  const out = [];
  for (const path of [...new Set([...c.keys(), ...b.keys()])].sort()) {
    if (c.get(path) === b.get(path)) continue;
    out.push(
      finding(
        "G8",
        repo,
        command,
        `${path}: ${b.get(path) ?? "absent"} -> ${c.get(path) ?? "absent"}`,
      ),
    );
  }
  return out;
}

/**
 * Counts findings by severity and says whether the run fails.
 *
 * @returns {{failed: boolean, counts: Record<string, number>}}
 */
export function summarize(findings) {
  const counts = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  return {
    failed: findings.some((f) => FAILING_SEVERITIES.has(f.severity)),
    counts,
  };
}

/** Whether `s` is a real `YYYY-MM-DD` day (not 2027-13-45). */
function isCalendarDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

/**
 * Marks the findings an entry of the known-findings file accepts
 * (`bin/replay-known.json`): severity `known`, which never fails a run, and
 * the entry's `tracker`. An entry matches a finding with the same
 * `property`, `repo` and `command` whose message contains `match`, when
 * given, until the end of its `until` day (UTC); after that it matches
 * nothing, so the finding fails the run again. `problems` names each invalid
 * entry, and `unused` each valid one, still current, that matched nothing.
 *
 * @param {Array<{severity: string, property: string, repo: string, command: string, message: string}>} findings
 * @param {unknown} doc the parsed known-findings file
 * @param {string} today an ISO date, `YYYY-MM-DD`
 * @returns {{findings: Array<object>, problems: string[], unused: string[]}}
 */
export function applyKnown(findings, doc, today) {
  const problems = [];
  const entries = [];
  const list = doc?.known;
  if (doc !== undefined && !Array.isArray(list))
    problems.push("the known-findings file has no `known` array");
  for (const [i, e] of (Array.isArray(list) ? list : []).entries()) {
    const fields = ["property", "repo", "command", "tracker", "until"];
    const missing = fields.filter(
      (k) => typeof e?.[k] !== "string" || e[k] === "",
    );
    if (e?.match !== undefined && typeof e.match !== "string")
      missing.push("match");
    if (missing.length === 0 && !isCalendarDate(e.until))
      missing.push("until (YYYY-MM-DD)");
    if (e?.match === "") missing.push("match (empty)");
    if (missing.length > 0) {
      problems.push(`known entry ${i} is invalid: ${missing.join(", ")}`);
      continue;
    }
    if (e.until >= today) entries.push({ ...e, used: false });
  }
  const out = findings.map((f) => {
    const e = entries.find(
      (k) =>
        k.property === f.property &&
        k.repo === f.repo &&
        k.command === f.command &&
        (k.match === undefined || f.message.includes(k.match)),
    );
    if (e === undefined) return f;
    e.used = true;
    return { ...f, severity: "known", tracker: e.tracker };
  });
  const unused = entries
    .filter((e) => !e.used)
    .map(
      (e) =>
        `known entry for ${e.property} ${e.repo} ${e.command} (${e.tracker}) matched nothing`,
    );
  return { findings: out, problems, unused };
}

const SEVERITY_ORDER = [
  "critical",
  "blocking",
  "high",
  "known",
  "other",
  "info",
];

/**
 * The run's Markdown report: a verdict line, then one table row per
 * finding, most severe first.
 */
export function renderReport({
  candidate,
  baseline,
  repos,
  skipped = [],
  notes = [],
  findings,
}) {
  const { failed, counts } = summarize(findings);
  const sorted = [...findings].sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  const tally = SEVERITY_ORDER.filter((s) => counts[s])
    .map((s) => `${counts[s]} ${s}`)
    .join(", ");
  const lines = [
    `# Real-world replay: ${candidate}`,
    "",
    `**${failed ? "FAIL" : "PASS"}**: ${tally || "no findings"}. Baseline: ${baseline ?? "none"}. Repositories: ${repos.join(", ") || "none"}.`,
    "",
  ];
  for (const note of notes) lines.push(note, "");
  if (skipped.length > 0) {
    lines.push("Skipped:", "");
    for (const reason of skipped) lines.push(`- ${reason}`);
    lines.push("");
  }
  if (sorted.length > 0) {
    lines.push(
      "| Severity | Property | Repository | Command | Finding |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const f of sorted)
      lines.push(
        `| ${f.tracker === undefined ? f.severity : `${f.severity} (${f.tracker})`} | ${f.property} | ${f.repo} | ${f.command} | ${f.message.replaceAll("|", "\\|")} |`,
      );
  }
  return lines.join("\n") + "\n";
}
