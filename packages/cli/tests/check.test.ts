// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

interface Check {
  PARITY: string[];
  checkProblems(options?: {
    root?: string;
    files?: string[];
    config?: object;
  }): Promise<string[]>;
}
interface MarkdownChecks {
  alertRunProblems(src: string, markdown: string): string[];
  anchorsOf(markdown: string): Set<string>;
  brokenAnchorProblems(
    src: string,
    markdown: string,
    anchorsFor: (rel: string) => Set<string> | null,
  ): string[];
  brokenLinkProblems(
    src: string,
    markdown: string,
    tracked: ReadonlySet<string>,
  ): string[];
  italicProblems(src: string, markdown: string): string[];
  linkTargets(markdown: string): string[];
  shaSumsProblems(designDirAbs: string): Promise<string[]>;
  slugifyHeading(text: string): string;
  trackedSet(files: string[]): ReadonlySet<string>;
  unclosedFenceProblems(src: string, markdown: string): string[];
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const load = async <T>(rel: string): Promise<T> =>
  (await import(pathToFileURL(join(repoRoot, rel)).href)) as T;

const check = await load<Check>("bin/check.mjs");
const md = await load<MarkdownChecks>("bin/lib/markdown-checks.mjs");

const dirs: string[] = [];
const sandbox = (name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), name));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

/** A fixture root whose parity stub returns the given messages. */
const fixture = (
  files: Record<string, string>,
  parity: string[] = [],
): string => {
  const root = sandbox("check-fixture-");
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(
    join(root, "bin", "parity-messages.json"),
    JSON.stringify(parity),
  );
  writeFileSync(
    join(root, "bin", "doc-parity.mjs"),
    [
      'import { readFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'export default ({ root }) => JSON.parse(readFileSync(join(root, "bin", "parity-messages.json"), "utf8"));',
      "",
    ].join("\n"),
  );
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
};

describe("this repository", () => {
  it("passes the check", async () => {
    expect(await check.checkProblems()).toEqual([]);
  });

  it("prints ok and exits 0 when run as a command", () => {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, "bin", "check.mjs")],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /ok {2}parity, links, anchors, emphasis, alerts and the design copy all pass/,
    );
  });

  it("lists every parity module under bin/ in PARITY", () => {
    const modules = readdirSync(join(repoRoot, "bin"))
      .filter((name) => name.endsWith("-parity.mjs"))
      .map((name) => `bin/${name}`);
    for (const rel of modules) expect(check.PARITY).toContain(rel);
    expect(check.PARITY).toContain("bin/doc-parity.mjs");
  });
});

describe("checkProblems on a fixture", () => {
  it("reports nothing for a clean fixture", async () => {
    const root = fixture({ "README.md": "# Title\n\n[self](#title)\n" });
    expect(await check.checkProblems({ root, files: ["README.md"] })).toEqual(
      [],
    );
  });

  it("prefixes a parity module's message with its path", async () => {
    const root = fixture({ "README.md": "# x\n" }, ["README drifted"]);
    expect(await check.checkProblems({ root, files: ["README.md"] })).toEqual([
      "bin/doc-parity.mjs: README drifted",
    ]);
  });

  it("reports a broken relative link, a broken anchor and a non-http scheme", async () => {
    const root = fixture({
      "README.md": [
        "# Top",
        "[gone](nope.md)",
        "[bad anchor](#missing)",
        "[js](javascript:alert(1))",
      ].join("\n"),
    });
    const problems = await check.checkProblems({
      root,
      files: ["README.md"],
    });
    expect(problems).toHaveLength(3);
    expect(problems).toContain(
      "README.md: the link nope.md points at nope.md, which the repository does not have",
    );
    expect(problems).toContain(
      "README.md: the link javascript:alert(1) uses the javascript: scheme",
    );
    expect(problems).toContain(
      "README.md: the link #missing names no heading of README.md",
    );
  });

  it("flags italics outside the allowed folders and none inside templates/ or .claude/", async () => {
    const root = fixture({
      "README.md": "# x\n\nsome *italic* text\n",
      "docs/a.md": "# a\n\nsome *italic* text\n",
      "templates/t.md": "# t\n\nsome *italic* text\n",
      ".claude/rules/r.md": "# r\n\nsome *italic* text\n",
    });
    const problems = await check.checkProblems({
      root,
      files: ["README.md", "docs/a.md", "templates/t.md", ".claude/rules/r.md"],
    });
    expect(problems.sort()).toEqual([
      "README.md:3: italic emphasis *italic* (use **bold** instead)",
      "docs/a.md:3: italic emphasis *italic* (use **bold** instead)",
    ]);
  });

  it("reports an unclosed fence and three alerts in a row", async () => {
    const alert = (kind: string): string => `> [!${kind}]\n> text\n`;
    const root = fixture({
      "open.md": "# x\n\n```\ncode\n",
      "alerts.md": [alert("NOTE"), alert("TIP"), alert("WARNING")].join("\n"),
    });
    const problems = await check.checkProblems({
      root,
      files: ["open.md", "alerts.md"],
    });
    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toMatch(
      /open\.md:3: a code fence that is never closed/,
    );
    expect(problems.join("\n")).toMatch(/alerts\.md/);
  });

  it("reports a design copy that does not match SHA256SUMS or misses a file", async () => {
    const root = fixture({
      "design/source/a.txt": "changed\n",
      "design/source/b.txt": "b\n",
      // sha256 of "a\n"
      "design/SHA256SUMS":
        "87428fc522803d31065e7bce3cf03fe475096631e5e07bbd7a0fde60c4cf25c7  source/a.txt\n",
    });
    const problems = await check.checkProblems({ root, files: [] });
    expect(problems).toEqual([
      "design: source/a.txt does not match SHA256SUMS (hand-edited? re-sync with sync-design.sh)",
      "design: source/b.txt is not listed in SHA256SUMS",
    ]);
  });
});

describe("markdown-checks", () => {
  const tracked = md.trackedSet([
    "README.md",
    "docs/a.md",
    "blueprint/README.md",
    "bin/check.mjs",
  ]);

  it("requires a relative link to point at a tracked file or folder", () => {
    const text = [
      "[ok](blueprint/README.md) [folder](blueprint/) [anchor](#x) [site](https://example.com) [mail](mailto:a@b.c)",
      "[up](../README.md) [gone](blueprint/nope.md) [file](bin/check.mjs#L3)",
      "`[code](not/a/link.md)`",
      "```",
      "[fenced](not/a/link.md)",
      "```",
      "[ref]: docs/missing.md",
    ].join("\n");
    expect(md.brokenLinkProblems("README.md", text, tracked)).toEqual([
      "README.md: the link ../README.md leaves the repository",
      "README.md: the link blueprint/nope.md points at blueprint/nope.md, which the repository does not have",
      "README.md: the link docs/missing.md points at docs/missing.md, which the repository does not have",
    ]);
  });

  it("allows only a web or mail scheme", () => {
    const text =
      "[a](https://x.y) [b](mailto:a@b.c) [c](javascript:alert(1)) [d](file:///etc/passwd) [e](data:text/html,x)";
    expect(md.brokenLinkProblems("README.md", text, tracked)).toEqual([
      "README.md: the link javascript:alert(1) uses the javascript: scheme",
      "README.md: the link file:///etc/passwd uses the file: scheme",
      "README.md: the link data:text/html,x uses the data: scheme",
    ]);
  });

  it("reads link targets outside code, with titles and angle brackets", () => {
    expect(
      md.linkTargets('[a](x.md "title") [b](<y z.md>) `[c](no.md)`'),
    ).toEqual(["x.md", "y z.md"]);
    expect(
      md.linkTargets("<!-- [x](gone.md) -->\n[^1]: a note\n[a](a_(b).md)"),
    ).toEqual(["a_(b).md"]);
  });

  it("flags a link to a heading that does not exist", () => {
    const anchors = new Map([
      ["README.md", new Set(["top"])],
      ["docs/a.md", new Set(["here"])],
    ]);
    const text =
      "[a](#top) [b](#nope) [c](docs/a.md#here) [d](docs/a.md#gone) [e](bin/check.mjs#L3)";
    expect(
      md.brokenAnchorProblems(
        "README.md",
        text,
        (rel) => anchors.get(rel) ?? null,
      ),
    ).toEqual([
      "README.md: the link #nope names no heading of README.md",
      "README.md: the link docs/a.md#gone names no heading of docs/a.md",
    ]);
  });

  it("computes GitHub heading anchors", () => {
    const text = [
      "# The `check` script: why?",
      "## Repeat",
      "## Repeat",
      "```",
      "## Fenced",
      "```",
      '<a id="custom"></a>',
    ].join("\n");
    expect([...md.anchorsOf(text)].sort()).toEqual([
      "custom",
      "repeat",
      "repeat-1",
      "the-check-script-why",
    ]);
    expect(md.slugifyHeading("Café & co.")).toBe("café--co");
  });

  it("keeps an underscore inside inline code in a heading anchor", () => {
    expect(md.slugifyHeading("foo_bar_baz")).toBe("foo_bar_baz");
    expect(md.slugifyHeading("The `snake_case_` key")).toBe(
      "the-snake_case_-key",
    );
    expect(md.slugifyHeading("_emphasis_ here")).toBe("emphasis-here");
    expect([...md.anchorsOf("## The `snake_case_` key\n")]).toEqual([
      "the-snake_case_-key",
    ]);
  });

  it("treats italics as a problem but not bold, snake_case, code or URLs", () => {
    const text = [
      "**bold** and __bold__ and snake_case_name and a-* or b-*",
      "`*code*` and [text](path_with_under_scores_.md) and 2 * 3 * 4",
      "*one* and _two_ on the same line",
      "see https://x.y/_a_/b and <https://x.y/_b_>",
    ].join("\n");
    expect(md.italicProblems("a.md", text)).toEqual([
      "a.md:3: italic emphasis *one* (use **bold** instead)",
      "a.md:3: italic emphasis _two_ (use **bold** instead)",
    ]);
  });

  it("closes a fence only on the same character and at least as long", () => {
    const text = ["````md", "```", "## Inside", "```", "````", "## Outside"];
    expect([...md.anchorsOf(text.join("\n"))]).toEqual(["outside"]);
    expect(md.unclosedFenceProblems("a.md", text.join("\n"))).toEqual([]);
    expect(
      md.unclosedFenceProblems("a.md", "text\n```\n[x](gone.md)\n"),
    ).toEqual(["a.md:2: a code fence that is never closed"]);
    expect(md.unclosedFenceProblems("a.md", "```code``` here")).toEqual([]);
  });

  it("flags a third alert in a row and not one after a paragraph", () => {
    const alert = (kind: string): string => `> [!${kind}]\n> text\n`;
    expect(
      md.alertRunProblems(
        "a.md",
        [alert("NOTE"), alert("TIP"), alert("WARNING")].join("\n"),
      ),
    ).toHaveLength(1);
    expect(
      md.alertRunProblems(
        "a.md",
        [alert("NOTE"), alert("TIP"), "Words.\n", alert("WARNING")].join("\n"),
      ),
    ).toEqual([]);
  });

  it("matches the design copy against SHA256SUMS", async () => {
    const dir = sandbox("check-design-");
    mkdirSync(join(dir, "source"));
    writeFileSync(join(dir, "source", "a.txt"), "a\n");
    writeFileSync(join(dir, "source", "b.txt"), "b\n");
    writeFileSync(
      join(dir, "SHA256SUMS"),
      "87428fc522803d31065e7bce3cf03fe475096631e5e07bbd7a0fde60c4cf25c7  source/a.txt\n",
    );
    expect(await md.shaSumsProblems(dir)).toEqual([
      "design: source/b.txt is not listed in SHA256SUMS",
    ]);
    writeFileSync(join(dir, "source", "a.txt"), "changed\n");
    expect((await md.shaSumsProblems(dir))[0]).toMatch(
      /source\/a\.txt does not match SHA256SUMS/,
    );
  });
});
