#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The real-world replay. Runs a candidate CLI tarball against pinned
 * snapshots of real projects (`bin/replay-snapshots.json`, one commit SHA
 * each) through `--list-packs`, `--check-update`, `--register-pack` and
 * `--update --fetch-base`, checks the properties in `bin/lib/replay.mjs`
 * on what each command did, and diffs the per-file plan against the
 * published release (the baseline) on the same snapshots.
 *
 * Paid in time and network, never in `verify`: it clones the snapshot
 * repositories (once, into the work directory's cache) and downloads
 * releases from npm.
 *
 *   node bin/replay.mjs --candidate <x.y.z | latest | path/to.tgz>
 *     [--baseline <x.y.z | latest | path/to.tgz | none>]   default: latest
 *     [--repos <name,name>]                                default: every snapshot
 *     [--work <dir>]                                       default: <tmp>/m3l-replay
 *     [--snapshots <file>]                                 default: bin/replay-snapshots.json
 *     [--known <file | none>]                              default: bin/replay-known.json
 *     [--json]                                             print report.json instead of Markdown
 *
 * To replay the current checkout, pack it first:
 *   pnpm build && pnpm --filter @monte3l/groundwork pack --pack-destination <dir>
 *
 * Exit codes: 0 no critical, blocking or high finding; 1 at least one; 2 bad
 * usage or a setup failure (a clone, a download, an unreadable tarball).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  UPDATABLE_ORIGINS,
  applyKnown,
  checkClassification,
  checkIdempotence,
  checkLedgerTruth,
  checkLockTruth,
  checkOutcome,
  checkSilentKeeps,
  checkWriteScope,
  diffAgainstBaseline,
  diffTrees,
  finding,
  isNewerVersion,
  renderReport,
  summarize,
} from "./lib/replay.mjs";
import {
  POLICIES,
  checkAppliedRecords,
  checkRecheck,
  planApply,
} from "./lib/replay-apply.mjs";
import { writeNpmShim } from "./lib/replay-npm-shim.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = "@monte3l/groundwork";
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const COMMAND_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;
/** Written last into an unpacked CLI, so a half-done unpack is redone. */
const READY_MARKER = ".replay-ready";

class SetupError extends Error {
  name = "SetupError";
}

function parseArgs(argv) {
  const opts = {
    baseline: "latest",
    work: join(tmpdir(), "m3l-replay"),
    snapshots: join(ROOT, "bin", "replay-snapshots.json"),
    known: join(ROOT, "bin", "replay-known.json"),
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    // `pnpm replay -- --candidate x` passes the `--` through.
    if (arg === "--") continue;
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--"))
        throw new SetupError(`${arg} needs a value`);
      return v;
    };
    if (arg === "--candidate") opts.candidate = value();
    else if (arg === "--baseline") opts.baseline = value();
    else if (arg === "--repos") opts.repos = value().split(",");
    else if (arg === "--work") opts.work = resolve(value());
    else if (arg === "--snapshots") opts.snapshots = resolve(value());
    else if (arg === "--known") {
      const v = value();
      opts.known = v === "none" ? v : resolve(v);
      opts.knownGiven = true;
    } else if (arg === "--json") opts.json = true;
    else throw new SetupError(`unknown option: ${arg}`);
  }
  if (opts.candidate === undefined)
    throw new SetupError(
      "--candidate <x.y.z | latest | path/to.tgz> is required",
    );
  return opts;
}

/** Runs a program with no shell; throws a SetupError when `must` and it fails. */
function run(cmd, args, { cwd, env, must = true } = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    env: env ?? process.env,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: COMMAND_OUTPUT_MAX_BYTES,
  });
  if (result.error && must)
    throw new SetupError(`${cmd} ${args.join(" ")}: ${result.error.message}`, {
      cause: result.error,
    });
  if (must && result.status !== 0)
    throw new SetupError(
      `${cmd} ${args.join(" ")} exited ${result.status}: ${(result.stderr ?? "").trim()}`,
    );
  return result;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Downloads (once) and unpacks a CLI release or tarball. */
function resolveCli(spec, cache, npmEnv) {
  let tgz;
  if (spec.endsWith(".tgz")) {
    tgz = resolve(spec);
    if (!existsSync(tgz)) throw new SetupError(`no such tarball: ${tgz}`);
  } else {
    let version = spec;
    if (spec === "latest") {
      version = run("npm", ["view", `${PACKAGE}@latest`, "version"], {
        env: npmEnv,
      }).stdout.trim();
    }
    if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version))
      throw new SetupError(`not a version or a .tgz path: ${spec}`);
    const dir = join(cache, "tgz");
    mkdirSync(dir, { recursive: true });
    tgz = join(dir, `monte3l-groundwork-${version}.tgz`);
    if (!existsSync(tgz))
      run("npm", ["pack", `${PACKAGE}@${version}`, "--pack-destination", dir], {
        env: npmEnv,
      });
  }
  const digest = sha256(readFileSync(tgz)).slice(0, 16);
  const dir = join(cache, "cli", digest);
  const pkgDir = join(dir, "package");
  if (!existsSync(join(dir, READY_MARKER))) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    run("tar", ["-xzf", tgz, "-C", dir]);
    const manifest = JSON.parse(
      readFileSync(join(pkgDir, "package.json"), "utf8"),
    );
    if (Object.keys(manifest.dependencies ?? {}).length > 0)
      run(
        "npm",
        [
          "install",
          "--omit=dev",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
        ],
        {
          cwd: pkgDir,
          env: npmEnv,
        },
      );
    writeFileSync(join(dir, READY_MARKER), `${tgz}\n`);
  }
  const manifest = JSON.parse(
    readFileSync(join(pkgDir, "package.json"), "utf8"),
  );
  const bin = join(pkgDir, manifest.bin["m3l-groundwork"]);
  // A CLI whose --help fails is broken; the replay cannot tell which
  // commands it has, so it stops here.
  const help = run(process.execPath, [bin, "--help"], { env: npmEnv });
  const historyPath = join(pkgDir, "data", "template-history.json");
  return {
    label: `${manifest.version}${spec.endsWith(".tgz") ? ` (${basename(tgz)})` : ""}`,
    version: manifest.version,
    tarball: tgz,
    bin,
    help: help.stdout ?? "",
    history: existsSync(historyPath)
      ? JSON.parse(readFileSync(historyPath, "utf8"))
      : undefined,
  };
}

/** A fresh checkout of a snapshot at its pinned commit. */
function checkout(snapshot, cache, dest) {
  const mirror = join(cache, "repos", `${snapshot.name}.git`);
  if (!existsSync(mirror)) {
    mkdirSync(dirname(mirror), { recursive: true });
    run("git", ["clone", "--quiet", "--mirror", snapshot.url, mirror]);
  }
  const has = run(
    "git",
    ["--git-dir", mirror, "cat-file", "-e", `${snapshot.sha}^{commit}`],
    {
      must: false,
    },
  );
  if (has.status !== 0)
    run("git", ["--git-dir", mirror, "fetch", "--quiet", "origin"]);
  rmSync(dest, { recursive: true, force: true });
  run("git", ["clone", "--quiet", "--no-checkout", mirror, dest]);
  run("git", ["-C", dest, "checkout", "--quiet", "--detach", snapshot.sha]);
}

/**
 * Every file under `dir` as project path -> content hash. The top-level
 * `.git/` is left out on purpose: the CLI never writes there, and git's own
 * bookkeeping would show as noise.
 */
function snapshotTree(dir) {
  const tree = new Map();
  const walk = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const path = join(abs, entry.name);
      const rel = relative(dir, path).split("\\").join("/");
      if (rel === ".git") continue;
      if (entry.isSymbolicLink()) tree.set(rel, `link:${readlinkSync(path)}`);
      else if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) tree.set(rel, sha256(readFileSync(path)));
      else tree.set(rel, `other:${lstatSync(path).mode}`);
    }
  };
  walk(dir);
  return tree;
}

/**
 * A JSON file, `undefined` when absent, or `{ invalid: reason }` when it
 * exists but does not parse -- the caller turns that into a finding.
 */
function readJson(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw new SetupError(`cannot read ${path}: ${error.message}`, {
      cause: error,
    });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    return { invalid: `${path} is not valid JSON: ${error.message}` };
  }
}

/** A command's `--json` stdout, or `undefined` when it does not parse. */
function parseStdout(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
}

/** The packs `--list-packs` found complete in the project but not in its ledger. */
function unrecordedPacks(listPacks) {
  return (listPacks?.packs ?? [])
    .filter((p) => p.status === "installed" && p.source !== "ledger")
    .map((p) => p.name);
}

function packLines(listPacks) {
  if (listPacks === undefined) return undefined;
  return {
    files: (listPacks.packs ?? []).map((p) => ({
      path: `pack ${p.name}`,
      action: p.status,
      reason: p.source,
    })),
  };
}

/**
 * Replays one CLI on one snapshot: the findings, and the outputs G8 compares.
 */
function replayRepo(
  cli,
  snapshot,
  { work, cache, npmEnv, recheckEnv = npmEnv, history },
) {
  const repo = snapshot.name;
  const dir = join(work, "runs", cli.version, repo);
  checkout(snapshot, cache, dir);
  const lockBase = readJson(
    join(dir, ".groundwork", "groundwork.lock.json"),
  )?.baseVersion;
  if (typeof lockBase === "string" && isNewerVersion(lockBase, cli.version))
    return {
      findings: [],
      skipped: `${repo}: its lock records base ${lockBase}, newer than ${cli.version}, which refuses it by contract`,
      outputs: {},
    };
  const findings = [];
  const mustAccept = UPDATABLE_ORIGINS.has(snapshot.origin);
  const cliRun = (args) =>
    run(process.execPath, [cli.bin, ...args], {
      cwd: dir,
      env: npmEnv,
      must: false,
    });
  // One CLI command, checked for G1 (writes) and G2 (exit code). With
  // `json`, a successful run must also print a parseable document.
  const step = (
    command,
    args,
    { expected, allowed, accept = mustAccept, json = false },
  ) => {
    const before = snapshotTree(dir);
    const result = cliRun(args);
    const after = snapshotTree(dir);
    const ok = expected.includes(result.status);
    findings.push(
      ...checkOutcome({
        repo,
        command,
        exitCode: result.status,
        stderr: (result.stderr ?? "").replaceAll(dir, "<project>"),
        expected,
        mustAccept: accept,
      }),
      ...checkWriteScope({ repo, command, before, after, allowed }),
    );
    const doc = json ? parseStdout(result) : undefined;
    if (json && ok && doc === undefined)
      findings.push(
        finding(
          "G2",
          repo,
          command,
          `exited ${result.status} but its --json output does not parse`,
        ),
      );
    return { result, after, ok, doc };
  };
  // A staged or recorded file the command must have written.
  const mustRead = (property, command, path) => {
    const doc = readJson(join(dir, ...path.split("/")));
    const problem =
      doc === undefined
        ? `${path} is missing`
        : doc.invalid !== undefined
          ? doc.invalid.replaceAll(dir, "<project>")
          : undefined;
    if (problem === undefined) return doc;
    findings.push(finding(property, repo, command, problem));
    return undefined;
  };

  const lp = step("--list-packs", ["--list-packs", dir, "--json"], {
    expected: [0],
    allowed: [],
    accept: true,
    json: true,
  });
  const listPacks = lp.doc;
  const lpOrigin = listPacks?.project?.origin;

  const cuArgs = [dir, "--check-update", "--json"];
  const cuOpts = { expected: [0, 3], allowed: [], json: true };
  const cu = step("--check-update", cuArgs, cuOpts);
  const checkUpdate = cu.doc;
  if (cu.ok && checkUpdate !== undefined) {
    const again = step("--check-update (second run)", cuArgs, cuOpts);
    if (again.doc !== undefined)
      findings.push(
        ...checkIdempotence({
          repo,
          command: "--check-update",
          first: checkUpdate,
          second: again.doc,
        }),
      );
  }

  if (cli.help.includes("--register-pack") && listPacks !== undefined) {
    const registered = [];
    for (const pack of unrecordedPacks(listPacks)) {
      const reg = step(
        `--register-pack ${pack}`,
        [dir, "--register-pack", pack],
        { expected: [0], allowed: [".groundwork/installed-packs.json"] },
      );
      if (reg.ok) registered.push(pack);
    }
    if (registered.length > 0) {
      const ledger = mustRead(
        "G4",
        "--register-pack",
        ".groundwork/installed-packs.json",
      );
      if (ledger !== undefined)
        findings.push(
          ...checkLedgerTruth({
            repo,
            command: "--register-pack",
            ledger,
            tree: snapshotTree(dir),
            packs: registered,
          }),
        );
    }
  }

  const upArgs = [dir, "--update", "--fetch-base"];
  const upOpts = { expected: [0], allowed: [".groundwork/"] };
  const up = step("--update --fetch-base", upArgs, upOpts);
  let plan;
  if (up.ok) {
    const command = "--update --fetch-base";
    plan = mustRead("G2", command, ".groundwork/update/plan.json");
    const lockNext = mustRead(
      "G4",
      command,
      ".groundwork/update/lock-next.json",
    );
    const lock = readJson(join(dir, ".groundwork", "groundwork.lock.json"));
    const ledger = readJson(join(dir, ".groundwork", "installed-packs.json"));
    if (plan !== undefined && lockNext !== undefined)
      findings.push(
        ...checkLockTruth({ repo, command, lockNext, plan, tree: up.after }),
      );
    if (plan !== undefined) {
      findings.push(
        ...checkSilentKeeps({
          repo,
          command,
          plan,
          history,
          lock: lock?.invalid === undefined ? lock : undefined,
          ledger: ledger?.invalid === undefined ? ledger : undefined,
        }),
      );
      const again = step(`${command} (second run)`, upArgs, upOpts);
      const second = again.ok
        ? mustRead(
            "G2",
            `${command} (second run)`,
            ".groundwork/update/plan.json",
          )
        : undefined;
      if (second !== undefined) {
        findings.push(
          ...checkIdempotence({ repo, command, first: plan, second }),
        );
        // The staging on disk is the second run's; apply that. Only a CLI
        // with --record-update can record the apply (ADR 0004); an older
        // baseline is not applied.
        if (cli.help.includes("--record-update"))
          for (const policy of POLICIES)
            findings.push(
              ...replayApply({
                cli,
                repo,
                dir,
                plan: second,
                policy,
                npmEnv: recheckEnv,
              }),
            );
      }
    }
  }

  const verdict = (updatable) => (updatable ? "updatable" : "not updatable");
  findings.push(
    ...checkClassification({
      repo,
      origins: {
        [`the snapshot (${snapshot.origin})`]: verdict(mustAccept),
        [`--list-packs (${lpOrigin ?? "no answer"})`]:
          lpOrigin === undefined
            ? undefined
            : verdict(UPDATABLE_ORIGINS.has(lpOrigin)),
        "--check-update": verdict(cu.ok),
        "--update": verdict(up.ok),
      },
    }),
  );

  return {
    findings,
    outputs: { listPacks: packLines(listPacks), checkUpdate, plan },
  };
}

/**
 * Why the staging in `dir` cannot be applied, the way the skill would stop
 * before writing anything: an unreadable lock, lock-next or ledger, a staged
 * source that is not a file, or a path that leaves the project or staging.
 */
function applyProblems(dir, ops) {
  const staging = join(dir, ".groundwork", "update");
  const problems = [];
  const json = [
    [join(staging, "lock-next.json"), "lock-next.json", true],
    [join(dir, ".groundwork", "groundwork.lock.json"), "the lock", true],
    [join(dir, ".groundwork", "installed-packs.json"), "the ledger", false],
  ];
  for (const [path, label, required] of json) {
    const doc = readJson(path);
    if (doc === undefined ? required : doc.invalid !== undefined)
      problems.push(`${label} is missing or not valid JSON`);
  }
  const inside = (root, path) => {
    const rel = relative(root, join(root, ...String(path).split("/")));
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  for (const op of ops) {
    for (const path of [op.entry.path, op.target])
      if (!inside(dir, path))
        problems.push(`the plan names a path outside the project: ${path}`);
    if (op.kind === "delete") continue;
    if (!inside(staging, op.from))
      problems.push(
        `the plan names a staged path outside the staging: ${op.from}`,
      );
    else if (
      !statSync(join(staging, ...op.from.split("/")), {
        throwIfNoEntry: false,
      })?.isFile()
    )
      problems.push(
        `the staged file for ${op.entry.path} is missing: ${op.from}`,
      );
  }
  return problems;
}

/**
 * Carries out `ops` in `dir` from its staging, then records the apply the
 * way the skill's Record step does: by running the CLI's own
 * `--record-update` (ADR 0004), which writes the lock, the base snapshot
 * and the ledger and removes the staging. Returns the lock and ledger it
 * wrote. Applies nothing and returns `problems` when {@link applyProblems}
 * finds any, and returns the command's refusal as a problem.
 */
function applyStaged(dir, { cli, ops, npmEnv }) {
  const problems = applyProblems(dir, ops);
  if (problems.length > 0) return { problems };
  const staging = join(dir, ".groundwork", "update");
  const abs = (path) => join(dir, ...path.split("/"));
  for (const op of ops) {
    if (op.kind === "delete" || op.kind === "rename")
      rmSync(abs(op.entry.path), { force: true });
    if (op.kind === "delete") continue;
    mkdirSync(dirname(abs(op.target)), { recursive: true });
    cpSync(join(staging, ...op.from.split("/")), abs(op.target));
  }
  const record = run(process.execPath, [cli.bin, dir, "--record-update"], {
    cwd: dir,
    env: npmEnv,
    must: false,
  });
  if (record.status !== 0) {
    const why = (record.error?.message ?? record.stderr ?? "")
      .replaceAll(dir, "<project>")
      .trim()
      .split("\n")[0];
    return {
      problems: [`--record-update exited ${record.status}: ${why}`],
    };
  }
  const lock = readJson(join(dir, ".groundwork", "groundwork.lock.json"));
  if (lock === undefined)
    return { problems: ["--record-update exited 0 but wrote no lock"] };
  const ledger = readJson(join(dir, ".groundwork", "installed-packs.json"));
  return { lock, ledger, problems: [] };
}

/** The project's files, without groundwork's own state under `.groundwork/`. */
function projectFiles(tree) {
  return new Map(
    [...tree].filter(([path]) => !path.startsWith(".groundwork/")),
  );
}

/**
 * G6 and G7 for one answer policy: in a copy of `dir`, apply the staged
 * update the way `/customize update` would, check the recorded lock and
 * ledger against the disk, run `--update --fetch-base` again (every file the
 * update wrote must now be `current`), then apply that second staging too:
 * it must change no project file. The copy is removed afterwards.
 */
function replayApply({ cli, repo, dir, plan, policy, npmEnv }) {
  const copy = `${dir}-apply-${policy}`;
  rmSync(copy, { recursive: true, force: true });
  cpSync(dir, copy, { recursive: true, verbatimSymlinks: true });
  // The plan names the directory it was staged for, and --record-update
  // refuses a plan for another directory. The copy stands in for the
  // project, so point its plan at the copy.
  const planPath = join(copy, ".groundwork", "update", "plan.json");
  writeFileSync(
    planPath,
    `${JSON.stringify({ ...plan, targetDir: copy }, null, 2)}\n`,
  );
  try {
    return applyInCopy({ cli, repo, copy, plan, policy, npmEnv });
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** {@link replayApply}'s work in its copy of the snapshot. */
function applyInCopy({ cli, repo, copy, plan, policy, npmEnv }) {
  const command = `apply (${policy})`;
  const { ops, problems } = planApply(plan, policy);
  const findings = problems.map((p) => finding("G6", repo, command, p));
  const applied = applyStaged(copy, { cli, ops, npmEnv });
  findings.push(
    ...applied.problems.map((p) =>
      finding("G6", repo, command, `the staged update cannot be applied: ${p}`),
    ),
  );
  if (applied.problems.length > 0) return findings;
  const { lock, ledger } = applied;
  findings.push(
    ...checkAppliedRecords({
      repo,
      command,
      lock,
      ledger,
      ops,
      tree: snapshotTree(copy),
    }),
  );

  const recheck = run(
    process.execPath,
    [cli.bin, copy, "--update", "--fetch-base"],
    { cwd: copy, env: npmEnv, must: false },
  );
  if (recheck.status !== 0) {
    findings.push(
      finding(
        "G6",
        repo,
        `${command}, then --update`,
        `the update refused the project it had just updated (exit ${recheck.status}): ${(recheck.stderr ?? "").replaceAll(copy, "<project>").trim().split("\n")[0]}`,
      ),
    );
    return findings;
  }
  const replan = readJson(join(copy, ".groundwork", "update", "plan.json"));
  // "already up to date" stages nothing: every file is current, so the
  // recheck passes and there is no second staging to apply.
  if (replan === undefined && /already up to date/.test(recheck.stdout ?? ""))
    return findings;
  if (replan === undefined || replan.invalid !== undefined) {
    findings.push(
      finding("G6", repo, `${command}, then --update`, "no readable plan.json"),
    );
    return findings;
  }
  findings.push(
    ...checkRecheck({
      repo,
      command: `${command}, then --update`,
      plan: replan,
      ops,
    }),
  );

  const before = projectFiles(snapshotTree(copy));
  const second = planApply(replan, policy);
  const reapplied = applyStaged(copy, { cli, ops: second.ops, npmEnv });
  const again = `${command} twice`;
  for (const p of second.problems) findings.push(finding("G6", repo, again, p));
  for (const p of reapplied.problems)
    findings.push(
      finding("G6", repo, again, `the staged update cannot be applied: ${p}`),
    );
  if (reapplied.problems.length > 0) return findings;
  const changed = diffTrees(before, projectFiles(snapshotTree(copy)));
  if (changed.length > 0)
    findings.push(
      finding(
        "G7",
        repo,
        `${command} twice`,
        `applying the update a second time changed ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ` and ${changed.length - 5} more` : ""}`,
      ),
    );
  return findings;
}

/**
 * Merges template histories so every recorded release is known. A release
 * is recorded once and never changes, so which copy wins does not matter;
 * `historyHashes` orders the releases itself.
 */
function mergeHistories(...histories) {
  const versions = {};
  for (const h of histories) Object.assign(versions, h?.versions ?? {});
  return { schemaVersion: 1, versions };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const all = JSON.parse(readFileSync(opts.snapshots, "utf8")).repos;
  const snapshots = opts.repos
    ? all.filter((s) => opts.repos.includes(s.name))
    : all;
  const unknown = (opts.repos ?? []).filter(
    (n) => !all.some((s) => s.name === n),
  );
  if (unknown.length > 0)
    throw new SetupError(`no snapshot named ${unknown.join(", ")}`);

  const cache = join(opts.work, "cache");
  mkdirSync(join(cache, "npm"), { recursive: true });
  const npmEnv = {
    ...process.env,
    npm_config_cache: join(cache, "npm"),
    NO_COLOR: "1",
    FORCE_COLOR: "0",
  };
  for (const side of ["candidate", "baseline"])
    rmSync(join(opts.work, side), { recursive: true, force: true });

  const candidate = resolveCli(opts.candidate, cache, npmEnv);
  // The G6 re-check runs --update --fetch-base on a project that now records
  // the candidate's version, which npm does not have before the release
  // (M3L-283). The shim serves that one `npm pack` from the candidate's own
  // tarball, also when npm has the version (the merge queue packs the
  // checkout under the last released version, whose published templates are
  // not what was applied). The baseline's re-check keeps the real npm.
  let candidateRecheckEnv;
  try {
    candidateRecheckEnv = writeNpmShim({
      dir: join(opts.work, "npm-shim"),
      packageName: PACKAGE,
      version: candidate.version,
      tarball: candidate.tarball,
      path: npmEnv.PATH,
    }).env(npmEnv);
  } catch (error) {
    throw new SetupError(`cannot write the npm shim: ${error.message}`, {
      cause: error,
    });
  }
  const baseline =
    opts.baseline === "none"
      ? undefined
      : resolveCli(opts.baseline, cache, npmEnv);
  const ownHistory = readJson(
    join(ROOT, "packages", "cli", "data", "template-history.json"),
  );
  const history = mergeHistories(
    baseline?.history,
    candidate.history,
    ownHistory,
  );

  const findings = [];
  const skipped = [];
  for (const snapshot of snapshots) {
    process.stderr.write(
      `replaying ${candidate.version} on ${snapshot.name}\n`,
    );
    const cand = replayRepo(candidate, snapshot, {
      work: join(opts.work, "candidate"),
      cache,
      npmEnv,
      recheckEnv: candidateRecheckEnv,
      history,
    });
    findings.push(...cand.findings);
    if (cand.skipped !== undefined) {
      skipped.push(cand.skipped);
      continue;
    }
    if (baseline !== undefined) {
      process.stderr.write(
        `replaying ${baseline.version} on ${snapshot.name}\n`,
      );
      const base = replayRepo(baseline, snapshot, {
        work: join(opts.work, "baseline"),
        cache,
        npmEnv,
        history,
      });
      if (base.skipped !== undefined) {
        skipped.push(`baseline ${base.skipped}`);
        continue;
      }
      for (const [command, key] of [
        ["--list-packs", "listPacks"],
        ["--check-update", "checkUpdate"],
        ["--update --fetch-base", "plan"],
      ])
        findings.push(
          ...diffAgainstBaseline({
            repo: snapshot.name,
            command,
            candidate: cand.outputs[key],
            baseline: base.outputs[key],
          }),
        );
    }
  }

  const knownDoc = opts.known === "none" ? undefined : readJson(opts.known);
  if (knownDoc?.invalid !== undefined) throw new SetupError(knownDoc.invalid);
  if (opts.knownGiven && opts.known !== "none" && knownDoc === undefined)
    throw new SetupError(`--known ${opts.known}: no such file`);
  const known = applyKnown(
    findings,
    knownDoc,
    new Date().toISOString().slice(0, 10),
  );
  if (known.problems.length > 0)
    throw new SetupError(`${opts.known}: ${known.problems.join("; ")}`);

  const report = {
    candidate: candidate.label,
    baseline: baseline?.label,
    repos: snapshots.map((s) => `${s.name}@${s.sha.slice(0, 7)}`),
    skipped,
    notes: [
      candidate.help.includes("--record-update")
        ? "The applied updates are recorded by the candidate's own --record-update."
        : "The candidate has no --record-update, so no staged update was applied (G6 and G7 did not run).",
      ...known.unused,
    ],
    findings: known.findings,
  };
  const markdown = renderReport(report);
  writeFileSync(
    join(opts.work, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  writeFileSync(join(opts.work, "report.md"), markdown);
  process.stdout.write(
    opts.json ? JSON.stringify(report, null, 2) + "\n" : markdown,
  );
  process.stderr.write(`report written to ${join(opts.work, "report.md")}\n`);
  const replayed =
    snapshots.length - skipped.filter((s) => !s.startsWith("baseline ")).length;
  if (replayed === 0) {
    process.stderr.write(
      "replay: no snapshot was replayed -- nothing checked\n",
    );
    return 2;
  }
  return summarize(known.findings).failed ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  // Exit 1 means findings, so an unexpected error must not use it.
  process.stderr.write(
    `replay: ${error instanceof SetupError ? error.message : (error?.stack ?? String(error))}\n`,
  );
  process.exitCode = 2;
}
