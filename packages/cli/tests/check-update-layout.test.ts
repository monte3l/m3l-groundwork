// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The `--check-update` report layout: the verdict first, the upstream counts,
 * the files an update would touch (grouped, capped, `--verbose` lists all),
 * the Notes block and the exact `Next` command. The same report object is
 * rendered by the pure `renderCheckUpdate`, which `--json` will reuse.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { renderCheckUpdate, runCheckUpdate } from "../src/check-update.js";
import type { CheckUpdateReport } from "../src/check-update.js";
import type { UpdateAction, UpdateFileEntry } from "../src/update-classify.js";
import { classifyProject } from "../src/update-classify.js";
import type { TemplateHistory } from "../src/template-history.js";
import { sha } from "./update-base-fixtures.js";
import { buildTgz, fakeNpmPack, packageFiles } from "./tarball-fixtures.js";
import { bootstrapFresh, simulateOlder } from "./update-classify-fixtures.js";
import { templatesCoreDir } from "../src/main.js";
import { restoreDotfilePath } from "../src/assets.js";

let root: string;
let project: string;
let log: MockInstance<typeof console.log>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-update-layout-"));
  project = join(root, "project");
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function lines(): string[] {
  return log.mock.calls
    .map((call) => call.map(String).join(" "))
    .join("\n")
    .split("\n");
}

function currentCoreHashes(): Record<string, string> {
  const base = templatesCoreDir();
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const rel = relative(base, full).split("\\").join("/");
        out[restoreDotfilePath(rel)] = sha(readFileSync(full, "utf8"));
      }
    }
  };
  walk(base);
  return out;
}

function historyWith(
  core: Record<string, string>,
  version = "1.0.0",
): { history: TemplateHistory } {
  return {
    history: {
      schemaVersion: 1,
      versions: { [version]: { core, packs: {} } },
      blobs: {},
    },
  };
}

/** A project installed from an older release: lefthook.yml takes, eslint.config.js merges. */
function olderProject(): { history: TemplateHistory } {
  bootstrapFresh(project);
  simulateOlder(project, "lefthook.yml", "older: true\n");
  simulateOlder(
    project,
    "eslint.config.js",
    "export default [];\n",
    "export default [];\n// mine\n",
  );
  return historyWith({
    ...currentCoreHashes(),
    "lefthook.yml": sha("older: true\n"),
    "eslint.config.js": sha("export default [];\n"),
  });
}

function entry(
  path: string,
  action: UpdateAction,
  extra: { reason?: string; renamedTo?: string } = {},
): UpdateFileEntry {
  return {
    path,
    source: "core",
    action,
    default: "ask",
    reason: extra.reason ?? `why ${path}`,
    baseSha256: null,
    oursSha256: null,
    theirsSha256: null,
    baseFrom: null,
    ...(extra.renamedTo === undefined ? {} : { renamedTo: extra.renamedTo }),
  };
}

type Classify = typeof classifyProject;

/** A classifier returning exactly `entries` (summary recomputed) and `notes`. */
function fakeClassify(
  entries: readonly UpdateFileEntry[],
  notes: ReturnType<Classify>["notes"] = [],
): Classify {
  return (input) => {
    const real = classifyProject(input);
    const summary = { ...real.summary };
    for (const key of Object.keys(summary) as UpdateAction[]) summary[key] = 0;
    for (const { action } of entries) summary[action] += 1;
    return { ...real, entries: [...entries], summary, notes: [...notes] };
  };
}

function check(
  options: {
    baseVersion?: string;
    fetchBase?: boolean;
    verbose?: boolean;
    targetDir?: string;
  } = {},
  classify?: Classify,
): number {
  const history = olderProject();
  return runCheckUpdate(
    { targetDir: project, ...options },
    {
      history,
      runningVersion: "99.0.0",
      // --base-version with --fetch-base always fetches the base release, so
      // serve it from a fixture tarball: a unit test must not reach npm (and
      // fails in a sandbox that cannot).
      runNpm: fakeNpmPack(
        buildTgz(packageFiles({ "templates/core/package.json": "{}\n" })),
      ),
      ...(classify === undefined ? {} : { classify }),
    },
  );
}

describe.skipIf(process.platform === "win32")("runCheckUpdate layout", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "check-update-layout-tmp-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("opens with the update-available verdict and names the lock as the base source", () => {
    expect(check()).toBe(3);
    expect(lines()[0]).toMatch(
      /^Update available: \d+\.\d+\.\d+ -> 99\.0\.0 \(base from \.groundwork\/groundwork\.lock\.json\)$/,
    );
  });

  it("uses --base-version as the source label when the flag is given", () => {
    expect(check({ baseVersion: "1.0.0" })).toBe(3);
    expect(lines()[0]).toBe(
      "Update available: 1.0.0 -> 99.0.0 (base from --base-version)",
    );
  });

  it("no longer prints the old layout lines", () => {
    check();
    const text = lines().join("\n");
    expect(text).not.toContain("if you update:");
    expect(text).not.toMatch(/^base \d/m);
    expect(text).not.toMatch(/^update available$/m);
    expect(text).not.toContain("file(s) changed upstream, ");
  });

  it("prints Upstream changes with the core counts", () => {
    check();
    const all = lines();
    const at = all.indexOf("Upstream changes");
    expect(at).toBeGreaterThan(0);
    expect(all[at + 1]).toMatch(
      /^ {2}core: \d+ changed, \d+ added, \d+ removed$/,
    );
  });

  it("lists the affected files under 'What an update would do to your files'", () => {
    check();
    const all = lines();
    const at = all.indexOf("What an update would do to your files");
    expect(at).toBeGreaterThan(0);
    expect(all).toContain("  update cleanly (1)");
    expect(all).toContain("    lefthook.yml");
    expect(all).toContain("  need a merge (1)");
    expect(all).toContain("    eslint.config.js");
    expect(all.indexOf("  update cleanly (1)")).toBeLessThan(
      all.indexOf("  need a merge (1)"),
    );
    // reasons only with --verbose
    expect(all.some((l) => l.includes(" -- "))).toBe(false);
  });

  it("orders the sections: verdict, Upstream changes, files, Notes, Next", () => {
    const notes = ["a plain note"];
    check({}, fakeClassify([entry("a.txt", "take")], notes));
    const all = lines();
    const idx = [
      0,
      all.indexOf("Upstream changes"),
      all.indexOf("What an update would do to your files"),
      all.indexOf("Notes"),
      all.indexOf("Next"),
    ];
    expect(idx[1]).toBeGreaterThan(0);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
    expect(idx.every((i) => i >= 0)).toBe(true);
    // blank line before each heading
    for (const i of idx.slice(1)) expect(all[i - 1]).toBe("");
  });

  describe("file groups", () => {
    const twelveTakes = Array.from({ length: 12 }, (_, i) =>
      entry(`src/t${String(i + 1).padStart(2, "0")}.ts`, "take", {
        reason: `reason t${String(i + 1)}`,
      }),
    );
    const twoConflicts = [
      entry("c1.json", "conflict", { reason: "both sides changed a" }),
      entry("c2.json", "conflict", { reason: "both sides changed b" }),
    ];
    const classify = (): Classify =>
      fakeClassify([...twelveTakes, ...twoConflicts]);

    it("heads each group with its count, in action order, and caps at 10 paths", () => {
      check({}, classify());
      const all = lines();
      const take = all.indexOf("  update cleanly (12)");
      const conflict = all.indexOf("  conflict (2)");
      expect(take).toBeGreaterThan(0);
      expect(conflict).toBeGreaterThan(take);
      expect(all.slice(take + 1, take + 11)).toEqual(
        twelveTakes.slice(0, 10).map((e) => `    ${e.path}`),
      );
      expect(all[take + 11]).toBe(
        "    +2 more (run with --verbose to list them)",
      );
      expect(all).not.toContain("    src/t11.ts");
      expect(all.slice(conflict + 1, conflict + 3)).toEqual([
        "    c1.json",
        "    c2.json",
      ]);
      expect(all.filter((l) => l.includes("more (run with"))).toHaveLength(1);
    });

    it("lists every file with its reason under --verbose, without a cap", () => {
      check({ verbose: true }, classify());
      const all = lines();
      const take = all.indexOf("  update cleanly (12)");
      expect(all.slice(take + 1, take + 13)).toEqual(
        twelveTakes.map((e) => `    ${e.path} -- ${e.reason}`),
      );
      expect(all).toContain("    c2.json -- both sides changed b");
      expect(all.some((l) => l.includes("more (run with"))).toBe(false);
    });

    it("lists exactly 10 files without a '+N more' line", () => {
      check({}, fakeClassify(twelveTakes.slice(0, 10)));
      const all = lines();
      expect(all).toContain("  update cleanly (10)");
      expect(all).toContain("    src/t10.ts");
      expect(all.some((l) => l.includes("more (run with"))).toBe(false);
    });

    it("labels every actionable action and never lists current, keep or skip", () => {
      check(
        {},
        fakeClassify([
          entry("a-take", "take"),
          entry("a-merge", "merge"),
          entry("a-conflict", "conflict"),
          entry("a-review", "review"),
          entry("a-add", "add"),
          entry("a-delete", "delete"),
          entry("a-rename", "rename", { renamedTo: "b-rename" }),
          entry("a-current", "current"),
          entry("a-keep", "keep"),
          entry("a-skip", "skip"),
        ]),
      );
      const all = lines();
      const headings = [
        "  update cleanly (1)",
        "  need a merge (1)",
        "  conflict (1)",
        "  need review (1)",
        "  new (1)",
        "  removed (1)",
        "  renamed (1)",
      ];
      const at = headings.map((h) => all.indexOf(h));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(all).toContain("    a-rename -> b-rename");
      for (const name of ["a-current", "a-keep", "a-skip"]) {
        expect(all.some((l) => l.includes(name))).toBe(false);
      }
    });

    it("prints a rename as 'path -> renamedTo', with the reason under --verbose", () => {
      check(
        { verbose: true },
        fakeClassify([
          entry("old.ts", "rename", { renamedTo: "new.ts", reason: "moved" }),
        ]),
      );
      expect(lines()).toContain("    old.ts -> new.ts -- moved");
    });

    it("escapes control characters in paths, renames and reasons", () => {
      check(
        { verbose: true },
        fakeClassify([
          entry("bad\u001b[31m\nname", "take", { reason: "r\u001b[0m\nx" }),
          entry("o\nld", "rename", { renamedTo: "n\u001bew" }),
        ]),
      );
      const text = lines().join("\n");
      expect(text).not.toContain("\u001b");
      expect(text).not.toContain("bad\u001b");
      expect(
        lines().some((l) => l.startsWith("    bad") && l.includes("\\n")),
      ).toBe(true);
      expect(lines().some((l) => l.startsWith("    o\\nld -> n"))).toBe(true);
    });
  });

  describe("Next section", () => {
    const nextLines = (): string[] => {
      const all = lines();
      const at = all.indexOf("Next");
      return at < 0 ? [] : all.slice(at);
    };

    it("gives the plain --update command and the /groundwork:customize follow-up", () => {
      expect(check()).toBe(3);
      expect(nextLines()).toEqual([
        "Next",
        `  npx @monte3l/groundwork@99.0.0 ${project} --update`,
        "  then run /groundwork:customize update in Claude Code (/customize update until the groundwork plugin is installed)",
      ]);
    });

    it("repeats --base-version when the user passed it", () => {
      check({ baseVersion: "1.0.0" });
      expect(nextLines()[1]).toBe(
        `  npx @monte3l/groundwork@99.0.0 ${project} --update --base-version 1.0.0`,
      );
    });

    it("repeats --fetch-base when the user passed it", () => {
      check({ fetchBase: true });
      expect(nextLines()[1]).toBe(
        `  npx @monte3l/groundwork@99.0.0 ${project} --update --fetch-base`,
      );
    });

    it("keeps --base-version before --fetch-base when both were passed", () => {
      check({ baseVersion: "1.0.0", fetchBase: true });
      expect(nextLines()[1]).toBe(
        `  npx @monte3l/groundwork@99.0.0 ${project} --update --base-version 1.0.0 --fetch-base`,
      );
    });

    it.each(["base-hash-only", "base-snapshot-mismatch"] as const)(
      "adds --fetch-base when a %s note exists, without the flag having been passed",
      (kind) => {
        check(
          {},
          fakeClassify(
            [entry("a.txt", "take")],
            [{ kind, subject: "a.txt", text: `${kind} a.txt` }],
          ),
        );
        expect(nextLines()[1]).toBe(
          `  npx @monte3l/groundwork@99.0.0 ${project} --update --fetch-base`,
        );
      },
    );

    it("does not duplicate --fetch-base when it was passed and a hash-only note exists", () => {
      check(
        { fetchBase: true },
        fakeClassify(
          [entry("a.txt", "take")],
          [
            { kind: "base-hash-only", subject: "a.txt", text: "a.txt hash" },
            { kind: "base-hash-only", subject: "b.txt", text: "b.txt hash" },
          ],
        ),
      );
      const command = nextLines()[1] ?? "";
      expect(command.match(/--fetch-base/g)).toHaveLength(1);
    });

    it("does not add --fetch-base for other note kinds", () => {
      check(
        {},
        fakeClassify(
          [entry("a.txt", "take")],
          [{ kind: "unreadable-file", subject: "a.txt", text: "a.txt bad" }],
        ),
      );
      expect(nextLines()[1]).not.toContain("--fetch-base");
    });

    it("escapes control characters in the directory as typed", () => {
      project = join(root, "p\u001b[2Jx");
      check({ targetDir: project });
      expect(lines().join("\n")).not.toContain("\u001b");
      expect(nextLines()[1]).toMatch(/\\(u001b|x1b)/i);
    });
  });

  describe("up to date", () => {
    it("prints 'Up to date: base X (from source), CLI Y' with no Next and no file section", () => {
      bootstrapFresh(project);
      const code = runCheckUpdate(
        { targetDir: project, baseVersion: "1.1.0" },
        { history: historyWith({}, "1.1.0"), runningVersion: "1.1.0" },
      );
      expect(code).toBe(0);
      expect(lines()[0]).toBe(
        "Up to date: base 1.1.0 (from --base-version), CLI 1.1.0",
      );
      const text = lines().join("\n");
      expect(text).not.toContain("Next");
      expect(text).not.toContain("What an update would do");
      expect(text).not.toContain("Upstream changes");
    });

    it("says upstream differs but the project already matches or keeps them", () => {
      bootstrapFresh(project);
      const base = JSON.parse(
        readFileSync(
          join(project, ".groundwork", "groundwork.lock.json"),
          "utf8",
        ),
      ) as { baseVersion: string };
      const code = runCheckUpdate(
        { targetDir: project },
        {
          history: historyWith(
            { ...currentCoreHashes(), "lefthook.yml": sha("older") },
            base.baseVersion,
          ),
          runningVersion: "99.0.0",
        },
      );
      expect(code).toBe(0);
      expect(lines()[0]).toBe(
        `Up to date: 1 file(s) changed upstream, but your project already matches or keeps them (base ${base.baseVersion}, CLI 99.0.0)`,
      );
      expect(lines()).toContain("Upstream changes");
      expect(lines().join("\n")).not.toContain("Next");
      expect(lines().join("\n")).not.toContain("What an update would do");
    });

    it("says comparisons were skipped, pointing at Notes", () => {
      bootstrapFresh(project);
      const lockedVersion = (
        JSON.parse(
          readFileSync(
            join(project, ".groundwork", "groundwork.lock.json"),
            "utf8",
          ),
        ) as { baseVersion: string }
      ).baseVersion;
      const code = runCheckUpdate(
        { targetDir: project },
        {
          history: historyWith(currentCoreHashes(), lockedVersion),
          runningVersion: "99.0.0",
          classify: (input) => ({
            ...classifyProject(input),
            notes: ["one note", "two note"],
          }),
        },
      );
      expect(code).toBe(0);
      expect(lines()[0]).toMatch(
        /^Up to date, but 2 comparison\(s\) were skipped -- see Notes \(base \d+\.\d+\.\d+, CLI 99\.0\.0\)$/,
      );
      expect(lines()).toContain("Notes");
      expect(lines()).not.toContain("Next");
    });

    it("labels an inferred base as inferred from your files", () => {
      bootstrapFresh(project);
      // No lock: the base cannot come from it, so it is inferred.
      rmSync(join(project, ".groundwork", "groundwork.lock.json"));
      const code = runCheckUpdate(
        { targetDir: project },
        {
          history: historyWith({ "nothing.txt": sha("x") }, "1.0.0"),
          runningVersion: "1.1.0",
        },
      );
      expect(code).toBe(0);
      expect(lines()[0]).toBe(
        "Up to date: base 1.1.0 (inferred from your files), CLI 1.1.0",
      );
    });
  });

  describe("--verbose notes", () => {
    const hashOnly = Array.from({ length: 8 }, (_, i) => ({
      kind: "base-hash-only" as const,
      subject: `src/f${String(i + 1)}.ts`,
      text: `src/f${String(i + 1)}.ts hash only`,
    }));

    it("caps the merged subjects at five by default", () => {
      check({}, fakeClassify([entry("a.txt", "take")], hashOnly));
      const text = lines().join("\n");
      expect(text).toContain("(+3 more)");
      expect(text).not.toContain("src/f8.ts");
    });

    it("lists every subject, with no '(+N more)', under --verbose", () => {
      check(
        { verbose: true },
        fakeClassify([entry("a.txt", "take")], hashOnly),
      );
      const flat = lines()
        .join("\n")
        .replaceAll(/\n {4}(?=\S)/g, " ");
      expect(flat).not.toContain("more)");
      for (let i = 1; i <= 8; i++)
        expect(flat).toContain(`src/f${String(i)}.ts`);
    });
  });

  it("keeps exit code 3 and leaves no theirs tree behind", () => {
    expect(check({ verbose: true })).toBe(3);
    expect(
      readdirSync(scratch).filter((n) => n.startsWith("m3l-theirs-")),
    ).toEqual([]);
  });
});

describe("renderCheckUpdate", () => {
  // The one report object both renderings below use. Shape is the contract
  // the implementer exports as CheckUpdateReport.
  const files: UpdateFileEntry[] = [
    ...Array.from({ length: 11 }, (_, i) =>
      entry(`f${String(i + 1).padStart(2, "0")}.ts`, "take", {
        reason: `r${String(i + 1)}`,
      }),
    ),
    entry("gone.ts", "delete", { reason: "removed upstream" }),
  ];
  const report: CheckUpdateReport = {
    verdict: "update-available",
    base: { version: "1.2.0", source: "inferred" },
    cliVersion: "1.5.0",
    upstream: {
      core: { changed: 3, added: 2, removed: 1 },
      packs: [
        {
          name: "quality",
          changed: 1,
          added: 0,
          removed: 0,
          manifestChanged: true,
        },
      ],
    },
    files,
    notes: ["a plain note"],
    skipped: 0,
    changedUpstreamFiles: 7,
    available: true,
  };
  const ctx = { targetDir: "./proj", fetchBase: false, verbose: false };

  it("renders the layout from the structured report", () => {
    const out = renderCheckUpdate(report, ctx);
    expect(out[0]).toBe(
      "Update available: 1.2.0 -> 1.5.0 (base inferred from your files)",
    );
    expect(out).toContain("Upstream changes");
    expect(out).toContain("  core: 3 changed, 2 added, 1 removed");
    expect(out).toContain(
      '  pack "quality": 1 changed, 0 added, 0 removed, manifest changed',
    );
    expect(out).toContain("  update cleanly (11)");
    expect(out).toContain("    +1 more (run with --verbose to list them)");
    expect(out).toContain("  removed (1)");
    expect(out).toContain("Notes");
    expect(out.slice(-3)).toEqual([
      "Next",
      "  npx @monte3l/groundwork@1.5.0 ./proj --update",
      "  then run /groundwork:customize update in Claude Code (/customize update until the groundwork plugin is installed)",
    ]);
  });

  describe("shell quoting of the directory in Next", () => {
    const nextCommand = (targetDir: string): string => {
      const out = renderCheckUpdate(report, { ...ctx, targetDir });
      const at = out.indexOf("Next");
      return out[at + 1] ?? "";
    };
    const cmd = (dir: string): string =>
      `  npx @monte3l/groundwork@1.5.0 ${dir} --update`;

    it("leaves a plain absolute path unquoted", () => {
      expect(nextCommand("/Users/x/app-1_2@v/a.b")).toBe(
        cmd("/Users/x/app-1_2@v/a.b"),
      );
    });

    it("single-quotes a path with a space", () => {
      expect(nextCommand("/Users/x/My Projects/app")).toBe(
        cmd("'/Users/x/My Projects/app'"),
      );
    });

    it("writes an embedded single quote as '\\''", () => {
      expect(nextCommand("/tmp/it's")).toBe(cmd("'/tmp/it'\\''s'"));
    });

    it.each(["/tmp/$(touch x)", "/tmp/a;b", "/tmp/a|b", "/tmp/`id`"])(
      "quotes %s so it cannot execute when pasted",
      (dir) => {
        expect(nextCommand(dir)).toBe(cmd(`'${dir}'`));
      },
    );

    it("escapes a control character first, then quotes the result", () => {
      const line = nextCommand("/tmp/a\nb");
      expect(line).not.toContain("\n");
      expect(line).toBe(cmd("'/tmp/a\\nb'"));
    });

    it("pins the report's cliVersion, escaped", () => {
      const out = renderCheckUpdate({ ...report, cliVersion: "1.5.0\n" }, ctx);
      expect(out.some((l) => l.includes("groundwork@1.5.0\\n ./proj"))).toBe(
        true,
      );
    });
  });

  it("renders the same report with every file and reason under verbose, leaving the report untouched", () => {
    const snapshot = structuredClone(report);
    const out = renderCheckUpdate(report, { ...ctx, verbose: true });
    expect(out).toContain("    f11.ts -- r11");
    expect(out).toContain("    gone.ts -- removed upstream");
    expect(out.some((l) => l.includes("more (run with"))).toBe(false);
    expect(report).toEqual(snapshot);
  });

  it("renders deterministically", () => {
    expect(renderCheckUpdate(report, ctx)).toEqual(
      renderCheckUpdate(report, ctx),
    );
  });
});
