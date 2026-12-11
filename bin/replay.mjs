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
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  UPDATABLE_ORIGINS,
  checkClassification,
  checkIdempotence,
  checkLedgerTruth,
  checkLockTruth,
  checkOutcome,
  checkSilentKeeps,
  checkWriteScope,
  diffAgainstBaseline,
  finding,
  isNewerVersion,
  renderReport,
  summarize,
} from "./lib/replay.mjs";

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
    else if (arg === "--json") opts.json = true;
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
function replayRepo(cli, snapshot, { work, cache, npmEnv, history }) {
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
      if (second !== undefined)
        findings.push(
          ...checkIdempotence({ repo, command, first: plan, second }),
        );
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

  const report = {
    candidate: candidate.label,
    baseline: baseline?.label,
    repos: snapshots.map((s) => `${s.name}@${s.sha.slice(0, 7)}`),
    skipped,
    findings,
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
  return summarize(findings).failed ? 1 : 0;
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
