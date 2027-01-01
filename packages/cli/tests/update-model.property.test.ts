// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Model-based test of the update path: random sequences of `--list-packs`,
 * `--check-update`, `--register-pack`, `--update` and the apply of the staged
 * update (the replay's model of `/customize update`), run in-process from an
 * older recorded project. After every command the replay's generic
 * properties G1 (write scope), G2 (outcome), G4 (ledger and lock truth), G5
 * (no silent keep), G6 (apply and recheck) and G7 (idempotence) are checked,
 * and the model's own view of the ledger is compared with the disk (the
 * staging comparison is a smoke check). A property that yields a critical,
 * blocking or high finding fails the run, and so does any G7 finding: G7's
 * severity is "other" in the replay (real runs vary), but these in-process
 * runs are deterministic, so a second run that differs is a defect here.
 * fast-check shrinks the command sequence and the starting project.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as fc from "fast-check";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheckUpdate } from "../src/check-update.js";
import { resolveCliVersion } from "../src/inventory.js";
import type * as InventoryModule from "../src/inventory.js";
import { main, parseArgs } from "../src/main.js";
import { runRegisterPack } from "../src/register-pack.js";
import { loadTemplateHistory } from "../src/template-history.js";
import type * as TemplateHistoryModule from "../src/template-history.js";
import type { TemplateHistory } from "../src/template-history.js";
import { runUpdate } from "../src/update.js";
import { CliUsageError } from "../src/usage.js";
import {
  CORE_PATHS,
  currentPackFiles,
  FILE_SLOTS,
  PACKS,
  REPO,
  RUNNING,
  applyStaged,
  buildBaseProject,
  materialize,
  modelHistory,
  readJson,
  replay,
  replayApply,
  snapshotTree,
  startArb,
} from "./update-model-fixtures.js";
import type {
  Doc,
  FileOp,
  Finding,
  PackName,
  Plan,
  Start,
} from "./update-model-fixtures.js";

vi.mock("../src/template-history.js", async (importOriginal) => {
  const original = await importOriginal<typeof TemplateHistoryModule>();
  return { ...original, loadTemplateHistory: vi.fn() };
});

vi.mock("../src/inventory.js", async (importOriginal) => {
  const original = await importOriginal<typeof InventoryModule>();
  return { ...original, resolveCliVersion: vi.fn(original.resolveCliVersion) };
});

const LEDGER = ".groundwork/installed-packs.json";
const PLAN = ".groundwork/update/plan.json";
const NOW = "2026-01-01T00:00:00.000Z";
const ACTIONABLE = new Set([
  "take",
  "add",
  "merge",
  "delete",
  "rename",
  "review",
  "conflict",
]);

/** The model: what the project should look like, as the commands see it. */
interface Model {
  /** Packs whose files the project holds, and whether the ledger lists them. */
  packs: Map<PackName, { present: boolean; recorded: boolean }>;
  /** A `--update` staging is on disk. */
  staged: boolean;
  /** Packs registered after the staging that is on disk was written. */
  lateRegistered: Set<PackName>;
}

/** Whether `a` is inside `b`: every difference is something `b` adds, collected in `adds`. */
function additive(a: unknown, b: unknown, adds: string[]): boolean {
  if (JSON.stringify(a) === JSON.stringify(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    const fits = (x: unknown, y: unknown): boolean => additive(x, y, []);
    if (!a.every((x) => b.some((y) => fits(x, y)))) return false;
    for (const y of b) {
      if (a.some((x) => JSON.stringify(x) === JSON.stringify(y))) continue;
      const near: unknown = a.find((x: unknown) => fits(x, y));
      if (near === undefined) adds.push(JSON.stringify(y));
      else additive(near, y, adds);
    }
    return true;
  }
  if (
    a !== null &&
    b !== null &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    for (const key of Object.keys(left))
      if (!(key in right) || !additive(left[key], right[key], adds))
        return false;
    for (const key of Object.keys(right))
      if (!(key in left)) adds.push(JSON.stringify(right[key]));
    return true;
  }
  return false;
}

/**
 * The recheck offers settings.json again when a pack was registered after the
 * staging that was applied: that staging had none of the pack's wiring. True
 * only when such a pack exists and everything the recheck's settings.json adds
 * over the applied one names a file of a pack registered since, and nothing is
 * removed or changed.
 */
function settingsDiffersOnlyByLatePack(
  real: Real,
  plan: Plan,
  model: Model,
): boolean {
  if (model.lateRegistered.size === 0) return false;
  const entry = plan.files?.find((f) => f.path === ".claude/settings.json");
  const rel = entry?.staged?.merged ?? entry?.staged?.theirs;
  if (rel === undefined) return false;
  const staged = JSON.parse(
    readFileSync(join(real.dir, ".groundwork/update", rel), "utf8"),
  ) as unknown;
  const applied = JSON.parse(
    readFileSync(join(real.dir, ".claude/settings.json"), "utf8"),
  ) as unknown;
  const adds: string[] = [];
  if (!additive(applied, staged, adds) || adds.length === 0) return false;
  // The pack's own shipped files, not the ledger's: the ledger omits a file
  // the owner deleted, yet the pack's wiring for it is still what is added.
  const names = [...model.lateRegistered].flatMap((name) =>
    Object.keys(currentPackFiles(name)),
  );
  return adds.every((added) => names.some((path) => added.includes(path)));
}

/**
 * What the commands run against: the project, the findings so far and the
 * labels of the commands that actually ran (`fc.modelRun` silently skips a
 * command whose `check` is false, so a test can assert what ran).
 */
interface Real {
  dir: string;
  /** Whether the runs pass `pluginInstalled`. */
  pluginInstalled: boolean;
  findings: Finding[];
  history: TemplateHistory;
  ran: string[];
}

// One temp root for the whole file: the base project is built once (two real
// bootstraps) and every run copies it, which is what keeps the file inside
// its time budget. Each run gets its own mkdtemp directory under the root,
// removed in the same run; `afterAll` removes the root.
let root: string;
let base: string;
let history: TemplateHistory;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "update-model-"));
  vi.mocked(resolveCliVersion).mockReturnValue(RUNNING);
  history = modelHistory();
  vi.mocked(loadTemplateHistory).mockReturnValue({ history });
  base = buildBaseProject(root);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  vi.mocked(resolveCliVersion).mockReturnValue(RUNNING);
  vi.mocked(loadTemplateHistory).mockReturnValue({ history });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(resolveCliVersion).mockReset();
  vi.mocked(loadTemplateHistory).mockReset();
});

/** What one CLI call did: its exit code, stderr and stdout. */
interface Outcome {
  exitCode: number;
  stderr: string;
  stdout: string;
}

/** Runs `call` as the CLI would, mapping a throw to its exit code. */
function invoke(call: () => number | undefined): Outcome {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const exitCode = call() ?? 0;
    return { exitCode, stderr: "", stdout: lines.join("\n") };
  } catch (error) {
    const usage = error instanceof CliUsageError;
    return {
      exitCode: usage ? 2 : 1,
      stderr:
        error instanceof Error
          ? usage
            ? error.message
            : (error.stack ?? error.message)
          : String(error),
      stdout: lines.join("\n"),
    };
  } finally {
    vi.mocked(console.log).mockRestore();
    vi.mocked(console.warn).mockRestore();
    vi.mocked(console.error).mockRestore();
  }
}

interface StepInput {
  expected: number[];
  allowed: string[];
}

/** One CLI call, checked for G1 (writes) and G2 (exit code). */
function step(
  real: Real,
  command: string,
  call: () => number | undefined,
  { expected, allowed }: StepInput,
): Outcome {
  const before = snapshotTree(real.dir);
  const outcome = invoke(call);
  const after = snapshotTree(real.dir);
  real.findings.push(
    ...replay.checkOutcome({
      repo: REPO,
      command,
      exitCode: outcome.exitCode,
      stderr: outcome.stderr.replaceAll(real.dir, "<project>"),
      expected,
      mustAccept: true,
    }),
    ...replay.checkWriteScope({
      repo: REPO,
      command,
      before,
      after,
      allowed,
    }),
  );
  return outcome;
}

/**
 * Fails with every finding when one is critical, blocking or high, or is a
 * G7 (idempotence) finding: see the header for why G7 counts here.
 */
function assertNoFailures(real: Real, trace: string): void {
  const failed =
    replay.summarize(real.findings).failed ||
    real.findings.some((f) => f.property === "G7");
  if (!failed) return;
  const lines = real.findings.map(
    (f) => `  ${f.property} (${f.severity}) ${f.command}: ${f.message}`,
  );
  throw new Error(
    `after ${trace}, the replay's properties fail:\n${lines.join("\n")}`,
  );
}

const readLedger = (dir: string): Doc | undefined =>
  readJson(join(dir, LEDGER));

/**
 * The model against the disk: the ledger's packs (the model records a pack
 * only when its own Register succeeded, so this is a real comparison), and
 * the staging (a smoke check: the model sets `staged` from each command's
 * outcome, and the disk must agree).
 */
function agree(model: Model, real: Real): void {
  const ledger = readLedger(real.dir);
  const names = new Set(
    ((ledger?.["packs"] as { name: string }[] | undefined) ?? []).map(
      (p) => p.name,
    ),
  );
  for (const [name, pack] of model.packs) {
    if (names.has(name) !== pack.recorded)
      real.findings.push(
        replay.finding(
          "G4",
          REPO,
          "model",
          `${name} is ${pack.recorded ? "" : "not "}recorded in the model but ${names.has(name) ? "" : "not "}in the ledger`,
        ),
      );
  }
  if (model.staged !== existsSync(join(real.dir, PLAN)))
    real.findings.push(
      replay.finding(
        "G2",
        REPO,
        "model",
        `the model expects ${model.staged ? "a" : "no"} staged update, the disk has ${model.staged ? "none" : "one"}`,
      ),
    );
}

const GUARD_PATH = /^\.claude\/hooks\/guard-[a-z-]+\.mjs$/;
const PLUGIN_COPY_PATH =
  /^(?:\.claude\/hooks\/(?:guard-[a-z-]+|lib\/(?:agent-roster|hook-context))\.mjs|bin\/lib\/signed-range\.mjs|\.claude\/skills\/customize\/.+)$/;

/**
 * The plugin move's invariants of one staged plan: no plan deletes a hook file
 * that the resulting settings.json still registers, and without
 * `pluginInstalled` no guard, helper or skill file is ever deleted.
 */
function assertPluginInvariants(real: Real, plan: Plan): void {
  const entries = plan.files ?? [];
  const settings = entries.find(
    (file) => file.path === ".claude/settings.json",
  );
  const rel = settings?.staged?.merged ?? settings?.staged?.theirs;
  const text = readFileSync(
    rel === undefined
      ? join(real.dir, ".claude/settings.json")
      : join(real.dir, ".groundwork/update", rel),
    "utf8",
  );
  const hooks = JSON.stringify((JSON.parse(text) as Doc)["hooks"] ?? {});
  for (const file of entries) {
    if (file.action !== "delete") continue;
    if (
      file.path.startsWith(".claude/hooks/") &&
      hooks.includes(`/${file.path}"`)
    )
      throw new Error(
        `the plan deletes ${file.path}, which settings.json still registers`,
      );
    if (!real.pluginInstalled && PLUGIN_COPY_PATH.test(file.path))
      throw new Error(
        `the plan deletes ${file.path} without --plugin-installed`,
      );
  }
  if (!real.pluginInstalled)
    for (const file of entries)
      if (GUARD_PATH.test(file.path) && file.action === "add")
        throw new Error(
          `the plan adds ${file.path}: an update never adds a guard`,
        );
}

/** Runs `--update` and checks it; returns the staged plan, if any. */
function update(real: Real, command: string): Plan | undefined {
  const outcome = step(
    real,
    command,
    () =>
      runUpdate(
        {
          targetDir: real.dir,
          ...(real.pluginInstalled ? { pluginInstalled: true } : {}),
        },
        { history: { history: real.history }, runningVersion: RUNNING },
      ),
    { expected: [0], allowed: [".groundwork/"] },
  );
  if (outcome.exitCode !== 0) return undefined;
  const planFile = join(real.dir, PLAN);
  if (!existsSync(planFile)) {
    if (!/already up to date/.test(outcome.stdout))
      real.findings.push(
        replay.finding("G2", REPO, command, "no plan.json and not up to date"),
      );
    return undefined;
  }
  const plan = readJson(planFile) as Plan;
  assertPluginInvariants(real, plan);
  const lockNext = readJson(
    join(real.dir, ".groundwork/update/lock-next.json"),
  );
  const lock = readJson(join(real.dir, ".groundwork/groundwork.lock.json"));
  const ledger = readLedger(real.dir);
  const tree = snapshotTree(real.dir);
  if (lockNext !== undefined)
    real.findings.push(
      ...replay.checkLockTruth({
        repo: REPO,
        command,
        lockNext,
        plan,
        tree,
      }),
    );
  real.findings.push(
    ...replay.checkSilentKeeps({
      repo: REPO,
      command,
      plan,
      history: real.history,
      ...(lock === undefined ? {} : { lock }),
      ...(ledger === undefined ? {} : { ledger }),
    }),
  );
  // A pack that --register-pack recorded at the running version has no
  // upstream change to plan (M3L-269: its base is the running CLI's copy).
  const atRunning = new Set(
    (
      (ledger?.["packs"] as
        { name: string; cliVersion?: string; via?: string }[] | undefined) ?? []
    )
      .filter((p) => p.cliVersion === RUNNING && p.via === "register")
      .map((p) => p.name),
  );
  for (const file of plan.files ?? []) {
    const pack = file.source?.startsWith("pack:")
      ? file.source.slice("pack:".length)
      : undefined;
    if (
      pack !== undefined &&
      atRunning.has(pack) &&
      ACTIONABLE.has(file.action)
    )
      real.findings.push(
        replay.finding(
          "G5",
          REPO,
          command,
          `${file.path} of ${pack}, recorded at the running version, is planned ${file.action} ("${file.reason ?? ""}")`,
        ),
      );
  }
  return plan;
}

abstract class Step implements fc.Command<Model, Real> {
  abstract readonly label: string;
  check(_model: Readonly<Model>): boolean {
    return true;
  }
  run(model: Model, real: Real): void {
    real.ran.push(this.label);
    this.execute(model, real);
  }
  abstract execute(model: Model, real: Real): void;
  toString(): string {
    return this.label;
  }
}

class ListPacks extends Step {
  readonly label = "list-packs";
  override execute(model: Model, real: Real): void {
    const lp = step(
      real,
      "--list-packs",
      () => main([real.dir, "--list-packs", "--json"]),
      { expected: [0], allowed: [] },
    );
    // Report a failed call's findings, not a JSON parse error on its output.
    assertNoFailures(real, this.label);
    const origin = (JSON.parse(lp.stdout) as { project?: { origin?: string } })
      .project?.origin;
    const cu = step(
      real,
      "--check-update",
      () =>
        runCheckUpdate(
          { targetDir: real.dir, json: true },
          { history: { history: real.history }, runningVersion: RUNNING },
        ),
      { expected: [0, 3], allowed: [] },
    );
    const updatable = new Set(["adopted", "bootstrapped"]);
    real.findings.push(
      ...replay.checkClassification({
        repo: REPO,
        origins: {
          "--list-packs":
            origin === undefined
              ? undefined
              : updatable.has(origin)
                ? "updatable"
                : "not updatable",
          "--check-update": cu.exitCode === 2 ? "not updatable" : "updatable",
        },
      }),
    );
    assertNoFailures(real, this.label);
    agree(model, real);
    assertNoFailures(real, this.label);
  }
}

class CheckUpdate extends Step {
  readonly label = "check-update";
  override execute(model: Model, real: Real): void {
    const call = (): Outcome =>
      step(
        real,
        "--check-update",
        () =>
          runCheckUpdate(
            { targetDir: real.dir, json: true },
            { history: { history: real.history }, runningVersion: RUNNING },
          ),
        { expected: [0, 3], allowed: [] },
      );
    const first = call();
    const second = call();
    // Report a failed call's findings, not a JSON parse error on its output.
    assertNoFailures(real, this.label);
    real.findings.push(
      ...replay.checkIdempotence({
        repo: REPO,
        command: "--check-update",
        first: JSON.parse(first.stdout) as unknown,
        second: JSON.parse(second.stdout) as unknown,
      }),
    );
    agree(model, real);
    assertNoFailures(real, this.label);
  }
}

class Register extends Step {
  readonly label: string;
  private readonly name: PackName;
  constructor(name: PackName) {
    super();
    this.name = name;
    this.label = `register(${name})`;
  }
  override check(model: Readonly<Model>): boolean {
    const pack = model.packs.get(this.name);
    return pack !== undefined && pack.present && !pack.recorded;
  }
  override execute(model: Model, real: Real): void {
    const command = `--register-pack ${this.name}`;
    const outcome = step(
      real,
      command,
      () => {
        runRegisterPack(parseArgs([real.dir, "--register-pack", this.name]));
        return 0;
      },
      { expected: [0], allowed: [LEDGER] },
    );
    const entry = model.packs.get(this.name);
    if (outcome.exitCode === 0 && entry !== undefined) {
      entry.recorded = true;
      if (model.staged) model.lateRegistered.add(this.name);
      const ledger = readLedger(real.dir);
      if (ledger !== undefined)
        real.findings.push(
          ...replay.checkLedgerTruth({
            repo: REPO,
            command,
            ledger,
            tree: snapshotTree(real.dir),
            packs: [this.name],
          }),
        );
    }
    agree(model, real);
    assertNoFailures(real, this.label);
  }
}

class Update extends Step {
  readonly label = "update";
  override execute(model: Model, real: Real): void {
    const first = update(real, "--update");
    if (first !== undefined) {
      const second = update(real, "--update (second run)");
      if (second !== undefined)
        real.findings.push(
          ...replay.checkIdempotence({
            repo: REPO,
            command: "--update",
            first,
            second,
          }),
        );
    }
    // Predicted from the command's own outcome (a plan came back), not read
    // off the disk, so `agree` compares two independent facts.
    model.staged = first !== undefined;
    model.lateRegistered.clear();
    agree(model, real);
    assertNoFailures(real, this.label);
  }
}

class Apply extends Step {
  readonly label: string;
  private readonly policy: string;
  constructor(policy: string) {
    super();
    this.policy = policy;
    this.label = `apply(${policy})`;
  }
  // No staleness guard: update.md has none, so an owner can run update,
  // then --register-pack, then apply the older staging. The apply model
  // reads the current ledger, so that order is exercised here too.
  override check(model: Readonly<Model>): boolean {
    return model.staged;
  }
  override execute(model: Model, real: Real): void {
    const command = `apply (${this.policy})`;
    const plan = readJson(join(real.dir, PLAN)) as Plan;
    const { ops, problems } = replayApply.planApply(plan, this.policy);
    real.findings.push(
      ...problems.map((p) => replay.finding("G6", REPO, command, p)),
    );
    const before = snapshotTree(real.dir);
    const applied = applyStaged(real.dir, { ops, now: NOW });
    real.findings.push(
      ...applied.problems.map((p) =>
        replay.finding(
          "G6",
          REPO,
          command,
          `the staged update cannot be applied: ${p}`,
        ),
      ),
    );
    if (applied.problems.length > 0 || applied.lock === undefined) {
      assertNoFailures(real, this.label);
      return;
    }
    const tree = snapshotTree(real.dir);
    const outside = replay
      .diffTrees(before, tree)
      .filter(
        (path) =>
          !path.startsWith(".groundwork/") &&
          !ops.some((op) => op.target === path || op.entry.path === path),
      );
    if (outside.length > 0)
      real.findings.push(
        replay.finding(
          "G1",
          REPO,
          command,
          `wrote outside the plan: ${outside.join(", ")}`,
        ),
      );
    real.findings.push(
      ...replayApply.checkAppliedRecords({
        repo: REPO,
        command,
        lock: applied.lock,
        ledger: applied.ledger,
        ops,
        tree,
      }),
    );
    model.staged = false;
    // The recheck: every file the update wrote is now current.
    const recheck = invoke(() =>
      runUpdate(
        {
          targetDir: real.dir,
          ...(real.pluginInstalled ? { pluginInstalled: true } : {}),
        },
        { history: { history: real.history }, runningVersion: RUNNING },
      ),
    );
    const recheckCommand = `${command}, then --update`;
    if (recheck.exitCode !== 0) {
      real.findings.push(
        replay.finding(
          "G6",
          REPO,
          recheckCommand,
          `the update refused the project it had just updated (exit ${String(recheck.exitCode)}): ${recheck.stderr.split("\n")[0] ?? ""}`,
        ),
      );
    } else if (!/already up to date/.test(recheck.stdout)) {
      // Anything but "already up to date" must have staged a plan.
      const recheckPlan = readJson(join(real.dir, PLAN)) as Plan;
      real.findings.push(
        ...replayApply
          .checkRecheck({
            repo: REPO,
            command: recheckCommand,
            plan: recheckPlan,
            ops,
          })
          .filter(
            (f) =>
              !(
                f.message.includes(".claude/settings.json is planned") &&
                settingsDiffersOnlyByLatePack(real, recheckPlan, model)
              ),
          ),
      );
      model.staged = true;
    }
    model.lateRegistered.clear();
    agree(model, real);
    assertNoFailures(real, this.label);
  }
}

// `fc.commands` draws uniformly from this list, so Register, Update and Apply
// are listed twice on purpose: they are the commands that change state, and
// the interesting sequences (register, update, apply) need them to come up
// together within `maxCommands`. ListPacks and CheckUpdate are read-only.
const commandArbs = [
  fc.constant(new ListPacks()),
  fc.constant(new CheckUpdate()),
  fc.constantFrom(...PACKS).map((name) => new Register(name)),
  fc.constantFrom(...PACKS).map((name) => new Register(name)),
  fc.constant(new Update()),
  fc.constant(new Update()),
  fc.constantFrom(...replayApply.POLICIES).map((p) => new Apply(p)),
  fc.constantFrom(...replayApply.POLICIES).map((p) => new Apply(p)),
];

/** A project whose core files are untouched, with `packs` as given. */
const startWith = (packs: Start["packs"]): Start => ({
  origin: "fresh",
  core: Object.fromEntries(CORE_PATHS.map((path) => [path, "none"])),
  packs,
});

// Shrinking re-runs the whole sequence many times, so a failing property can
// outlast vitest's default 30 s; give each test room to report its minimal
// counterexample. The budget also covers the full coverage run sharing the CPU
// with the other pre-push groups: ~25 s alone, over 120 s under that load.
const SHRINK_TIMEOUT_MS = 300_000;

/** Sets the project up, runs `commands` against it, and tears it down. */
function runSequence(
  start: Start,
  commands: Iterable<fc.Command<Model, Real>>,
  pluginInstalled = false,
): { model: Model; real: Real } {
  const dir = mkdtempSync(join(root, "run-"));
  try {
    const real: Real = {
      dir,
      pluginInstalled,
      findings: [],
      history,
      ran: [],
    };
    materialize(base, dir, start, (name) => {
      const outcome = invoke(() => {
        runRegisterPack(parseArgs([dir, "--register-pack", name]));
        return 0;
      });
      if (outcome.exitCode !== 0)
        throw new Error(
          `setup: --register-pack ${name} exited ${String(outcome.exitCode)}: ${outcome.stderr}`,
        );
    });
    const model: Model = {
      packs: new Map(
        PACKS.map((name) => [
          name,
          {
            present: start.packs[name] !== undefined,
            recorded: start.packs[name]?.registered === true,
          },
        ]),
      ),
      staged: false,
      lateRegistered: new Set(),
    };
    fc.modelRun(() => ({ model, real }), commands);
    return { model, real };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the update path, as a model", () => {
  it(
    "keeps the replay's properties across random command sequences",
    () => {
      fc.assert(
        fc.property(
          startArb,
          fc.commands(commandArbs, { maxCommands: 6 }),
          fc.boolean(),
          (start, commands, pluginInstalled) => {
            runSequence(start, commands, pluginInstalled);
          },
        ),
        { numRuns: 20 },
      );
    },
    SHRINK_TIMEOUT_MS,
  );

  // M3L-270: --register-pack must record the release the copies match. With
  // pristine 1.6.0 copies recorded at the running version instead, --update
  // plans them as local changes to keep, which G5 reports.
  it("updates a registered pristine 1.6.0 pack as an upgrade, not a local change", () => {
    const { model, real } = runSequence(
      startWith({
        quality: {
          copy: "1.6.0",
          registered: false,
          files: Array<FileOp>(FILE_SLOTS).fill("pristine"),
        },
      }),
      [new Register("quality"), new Update()],
    );
    expect(real.ran).toEqual(["register(quality)", "update"]);
    expect(model.staged).toBe(true);
  });

  // Counterexample of seed -253677454 (--plugin-installed): the plan was
  // staged before the pack was recorded, so its settings.json lacks the pack's
  // wiring.
  const statuslineCurrent = (): Start =>
    startWith({
      statusline: {
        copy: "current",
        registered: false,
        files: Array<FileOp>(FILE_SLOTS).fill("pristine"),
      },
    });

  it.each([
    [
      "update, register, apply",
      () => [new Update(), new Register("statusline"), new Apply("defaults")],
    ],
    [
      "register, update, apply",
      () => [new Register("statusline"), new Update(), new Apply("defaults")],
    ],
  ] as const)(
    "with --plugin-installed, %s (defaults) leaves a clean recheck",
    (_label, commands) => {
      const { real } = runSequence(statuslineCurrent(), commands(), true);
      expect(real.ran).toHaveLength(3);
    },
    SHRINK_TIMEOUT_MS,
  );

  // Counterexample of seed 778002240: the owner deleted one of the pack's
  // files, so the ledger does not list it, yet the pack's wiring for it is
  // still what the recheck adds to settings.json.
  it("with --plugin-installed, update, register, apply (defaults) is clean when the owner deleted a pack file", () => {
    const { real } = runSequence(
      startWith({
        statusline: {
          copy: "current",
          registered: false,
          files: [
            "pristine",
            "delete",
            "pristine",
            "pristine",
            "pristine",
            "pristine",
          ],
        },
      }),
      [new Update(), new Register("statusline"), new Apply("defaults")],
      true,
    );
    expect(real.ran).toHaveLength(3);
  });

  // The path of both regressions: an older pack copy, registered, updated,
  // applied with each policy, and updated again.
  it.each(replayApply.POLICIES)(
    "registers an older statusline copy, updates, applies (%s) and updates again cleanly",
    (policy) => {
      const { real } = runSequence(
        startWith({
          statusline: {
            copy: "1.5.0",
            registered: false,
            files: [
              "pristine",
              "pristine",
              "tailor",
              "delete",
              "pristine",
              "pristine",
            ],
          },
        }),
        [
          new Register("statusline"),
          new Update(),
          new Apply(policy),
          new Update(),
          new CheckUpdate(),
        ],
      );
      // fc.modelRun skips a command whose check() is false: all five must run.
      expect(real.ran).toEqual([
        "register(statusline)",
        "update",
        `apply(${policy})`,
        "update",
        "check-update",
      ]);
    },
    SHRINK_TIMEOUT_MS,
  );
});
