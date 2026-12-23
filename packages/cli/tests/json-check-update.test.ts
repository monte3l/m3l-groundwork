// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `--check-update --json`: one JSON document on stdout built from the same
 * report the text layout renders, by an allowlist projection. Driven through
 * `runCheckUpdate` with `json: true` and injected deps, like
 * check-update-layout.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { runCheckUpdate } from "../src/check-update.js";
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
let built: { history: TemplateHistory } | undefined;

beforeEach(() => {
  built = undefined;
  root = mkdtempSync(join(tmpdir(), "json-check-update-"));
  project = join(root, "project");
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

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

interface FileDoc {
  path: string;
  action: string;
  reason: string;
  renamedTo?: string;
}

interface CheckDoc {
  schemaVersion: number;
  command: string;
  cliVersion: string;
  status: string;
  base: { version: string; source: string };
  upstream: {
    core: Record<string, unknown> | null;
    packs: unknown[];
  };
  files: FileDoc[];
  notes: { kind: string; subject?: string; text: string }[];
  skipped: number;
  changedUpstreamFiles: number;
  next: { command: string } | null;
}

interface Options {
  baseVersion?: string;
  fetchBase?: boolean;
  verbose?: boolean;
  targetDir?: string;
}

/** Runs the check in the given mode and returns the exit code and what was logged. */
function run(
  json: boolean,
  options: Options = {},
  classify?: Classify,
  history?: { history: TemplateHistory },
): { code: number; out: string[] } {
  log.mockClear();
  built ??= history ?? olderProject();
  const code = runCheckUpdate(
    { targetDir: project, ...options, json },
    {
      history: built,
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
  return {
    code,
    out: log.mock.calls.map((call) => call.map(String).join(" ")),
  };
}

/** Runs `--json` and parses the one document it printed. */
function doc(
  options: Options = {},
  classify?: Classify,
  history?: { history: TemplateHistory },
): { code: number; text: string; doc: CheckDoc } {
  const { code, out } = run(true, options, classify, history);
  expect(out).toHaveLength(1);
  const text = out[0] ?? "";
  return { code, text, doc: JSON.parse(text) as CheckDoc };
}

describe.skipIf(process.platform === "win32")("runCheckUpdate --json", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "json-check-update-tmp-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("prints exactly one pretty-printed document, nothing else, and returns 3 for an available update", () => {
    const { code, text, doc: parsed } = doc();
    expect(code).toBe(3);
    expect(text).toBe(JSON.stringify(parsed, null, 2));
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("Next\n");
  });

  it("starts with schemaVersion, command, cliVersion and keeps the documented key order", () => {
    const { doc: parsed } = doc();
    expect(Object.keys(parsed)).toEqual([
      "schemaVersion",
      "command",
      "cliVersion",
      "status",
      "base",
      "upstream",
      "files",
      "notes",
      "skipped",
      "changedUpstreamFiles",
      "next",
    ]);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.command).toBe("check-update");
    expect(parsed.cliVersion).toBe("99.0.0");
  });

  it("reports update-available with the lock as base source", () => {
    const { doc: parsed } = doc();
    expect(parsed.status).toBe("update-available");
    const base = parsed.base;
    expect(Object.keys(base)).toEqual(["version", "source"]);
    expect(base.source).toBe("lock");
    expect(base.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("reports --base-version as the flag source", () => {
    const { doc: parsed } = doc({ baseVersion: "1.0.0" });
    expect(parsed.base).toEqual({ version: "1.0.0", source: "flag" });
  });

  it("projects upstream counts with core as an object and packs as an array", () => {
    const { doc: parsed } = doc();
    const upstream = parsed.upstream;
    expect(Object.keys(upstream)).toEqual(["core", "packs"]);
    expect(Object.keys(upstream.core ?? {})).toEqual([
      "changed",
      "added",
      "removed",
    ]);
    expect(upstream.packs).toEqual([]);
  });

  it("reports core as null when the core comparison did not differ", () => {
    bootstrapFresh(project);
    const { code, doc: parsed } = doc(
      { baseVersion: "1.1.0" },
      undefined,
      historyWith(currentCoreHashes(), "1.1.0"),
    );
    expect(code).toBe(0);
    expect((parsed.upstream as { core: unknown }).core).toBeNull();
  });

  it("projects every file as exactly path, action, reason, in classifier order", () => {
    const entries = [
      entry("z.ts", "take"),
      entry("a.ts", "merge", { reason: "both changed" }),
      entry("m.ts", "conflict"),
    ];
    const { doc: parsed } = doc({}, fakeClassify(entries));
    expect(parsed.files).toEqual([
      { path: "z.ts", action: "take", reason: "why z.ts" },
      { path: "a.ts", action: "merge", reason: "both changed" },
      { path: "m.ts", action: "conflict", reason: "why m.ts" },
    ]);
    const first = parsed.files[0] ?? {};
    expect(Object.keys(first)).toEqual(["path", "action", "reason"]);
  });

  it.each(["take", "merge", "conflict", "review", "add", "delete"] as const)(
    "emits a %s entry with no renamedTo",
    (action) => {
      const { doc: parsed } = doc({}, fakeClassify([entry("f.ts", action)]));
      const file = parsed.files[0] as FileDoc;
      expect(file.action).toBe(action);
      expect(Object.hasOwn(file, "renamedTo")).toBe(false);
    },
  );

  it("emits renamedTo, last, for a rename only", () => {
    const { doc: parsed } = doc(
      {},
      fakeClassify([entry("old.ts", "rename", { renamedTo: "new.ts" })]),
    );
    const file = parsed.files[0] as FileDoc;
    expect(Object.keys(file)).toEqual([
      "path",
      "action",
      "reason",
      "renamedTo",
    ]);
    expect(file.renamedTo).toBe("new.ts");
  });

  it("lists every entry with no per-group cap, with or without --verbose", () => {
    const entries = Array.from({ length: 25 }, (_, i) =>
      entry(`f${String(i).padStart(2, "0")}.ts`, "take"),
    );
    const plain = doc({}, fakeClassify(entries)).doc.files as unknown[];
    const verbose = doc({ verbose: true }, fakeClassify(entries)).doc
      .files as unknown[];
    expect(plain).toHaveLength(25);
    expect(verbose).toEqual(plain);
  });

  it("never copies an internal property of a classifier entry into the document (allowlist projection)", () => {
    const planted = {
      ...entry("p.ts", "take"),
      leakedSecret: "do-not-print",
    } as UpdateFileEntry;
    const { text } = doc({}, fakeClassify([planted]));
    expect(text).not.toContain("leakedSecret");
    expect(text).not.toContain("do-not-print");
    expect(text).not.toContain("baseSha256");
    expect(text).not.toContain("default");
  });

  it("emits notes unmerged, plain strings as kind other, and drops exact duplicates in first-occurrence order", () => {
    const a = {
      kind: "unreadable-file",
      subject: "a.ts",
      text: "a.ts is unreadable",
    } as const;
    const b = {
      kind: "unreadable-file",
      subject: "b.ts",
      text: "b.ts is unreadable",
    } as const;
    const classify = fakeClassify(
      [entry("f.ts", "take")],
      ["plain sentence", a, b, a, "plain sentence"],
    );
    const { doc: parsed } = doc({}, classify);
    const notes = parsed.notes as { text: string }[];
    const mine = notes.filter((n) =>
      ["plain sentence", a.text, b.text].includes(n.text),
    );
    expect(mine).toEqual([
      { kind: "other", text: "plain sentence" },
      { kind: "unreadable-file", subject: "a.ts", text: "a.ts is unreadable" },
      { kind: "unreadable-file", subject: "b.ts", text: "b.ts is unreadable" },
    ]);
    expect(Object.keys(mine[1] ?? {})).toEqual(["kind", "subject", "text"]);
    expect(new Set(notes.map((n) => JSON.stringify(n))).size).toBe(
      notes.length,
    );
  });

  it("gives next.command exactly as the text Next section prints it", () => {
    const { doc: parsed } = doc();
    const text = run(false).out;
    const nextLine = text
      .flatMap((l) => l.split("\n"))
      .find((l) => l.startsWith("  npx @monte3l/groundwork@"));
    expect(parsed.next).toEqual({ command: nextLine?.trim() });
    expect((parsed.next as { command: string }).command).toBe(
      `npx @monte3l/groundwork@99.0.0 ${project} --update`,
    );
  });

  it.each([
    [{ baseVersion: "1.0.0" }, " --base-version 1.0.0"],
    [{ fetchBase: true }, " --fetch-base"],
    [
      { baseVersion: "1.0.0", fetchBase: true },
      " --base-version 1.0.0 --fetch-base",
    ],
  ])("repeats the user's flags in next.command for %j", (options, suffix) => {
    const { doc: parsed } = doc(options);
    expect(parsed.next).toEqual({
      command: `npx @monte3l/groundwork@99.0.0 ${project} --update${suffix}`,
    });
  });

  it("emits next null and status up-to-date with exit 0 when nothing would change", () => {
    bootstrapFresh(project);
    const { code, doc: parsed } = doc(
      { baseVersion: "1.1.0" },
      undefined,
      historyWith(currentCoreHashes(), "1.1.0"),
    );
    expect(code).toBe(0);
    expect(parsed.status).toBe("up-to-date");
    expect(parsed.next).toBeNull();
    expect(parsed.files).toEqual([]);
  });

  it("status is update-available exactly when the exit code is 3", () => {
    const available = doc();
    expect(available.code).toBe(3);
    expect(available.doc.status).toBe("update-available");
    expect(available.doc.next).not.toBeNull();
  });

  describe("a project path with quotes, spaces and control characters", () => {
    const awkward = "we ird'dir\u001bx";

    it("round-trips through JSON.parse with the raw path and a shell-quoted raw next.command", () => {
      project = join(root, awkward);
      mkdirSync(project, { recursive: true });
      const { text, doc: parsed } = doc();
      const command = (parsed.next as { command: string }).command;
      expect(command).toBe(
        `npx @monte3l/groundwork@99.0.0 '${project.replaceAll("'", "'\\''")}' --update`,
      );
      expect(command).toContain("\u001b");
      // The control character is JSON-escaped in the text, never raw.
      expect(text).not.toContain("\u001b");
      expect(JSON.parse(text)).toEqual(parsed);
    });

    it("matches the text Next command modulo escaping", () => {
      project = join(root, awkward);
      mkdirSync(project, { recursive: true });
      const textOut = run(false).out.flatMap((l) => l.split("\n"));
      const textCommand = (
        textOut.find((l) => l.startsWith("  npx @monte3l/groundwork@")) ?? ""
      ).trim();
      const jsonCommand = (doc().doc.next as { command: string }).command;
      expect(textCommand).not.toBe("");
      expect(textCommand).not.toContain("\u001b");
      expect(jsonCommand).toContain("\u001b");
      expect(jsonCommand.replaceAll("\u001b", "\\x1b")).toBe(textCommand);
    });
  });
});
