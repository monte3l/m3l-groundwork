#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The repository's documentation check, one exit code for all of it (tracker: M3L-298):
 *
 *   node bin/check.mjs
 *
 * - every parity module in PARITY, each `({ root, config }) => string[]` (sync or async);
 * - every relative link in the Markdown (tracked, or new and not ignored) points at a file or folder the
 *   repository has, and a link to `#heading` or `other.md#heading` names a heading that exists;
 * - no italic emphasis outside ITALICS_ALLOWED (m3l-design: bold, never italics);
 * - no code fence left open;
 * - at most two GitHub alerts in a row;
 * - the vendored design copy matches its SHA256SUMS, while there is one.
 *
 * It took over from the docs kit's `build.mjs --check` everything that does not need a site, since this
 * repository no longer publishes one. It follows monte3l/.github's `bin/check.mjs` and is the `docs` step of
 * `bin/lib/verify-steps.mjs`. It reads the repository and writes nothing. Exit codes: 0 clean, 1 a problem
 * (each printed on its own line), 2 the repository's file list could not be read.
 */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  realpathSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  alertRunProblems,
  anchorsOf,
  brokenAnchorProblems,
  brokenLinkProblems,
  italicProblems,
  shaSumsProblems,
  trackedSet,
  unclosedFenceProblems,
} from "./lib/markdown-checks.mjs";

/** The parity modules, in the order they print. A new one goes here and needs a test. */
export const PARITY = ["bin/doc-parity.mjs"];

function readable(file) {
  try {
    // Opening is the test: the sandbox can deny a read that the mode bits allow.
    closeSync(openSync(file, constants.O_RDONLY));
    return true;
  } catch {
    return false;
  }
}

/** Markdown that is not this repository's own: the vendored design payload. */
const NOT_OURS = ["design/source/"];
/**
 * Markdown the bold-not-italics rule does not cover, as the site never published it: agent instructions,
 * adoption records and harness notes, which follow their own formats, and the files that ship into other
 * projects (the baseline, the packs, the plugin's skill and eval fixtures), which stay brand-neutral.
 */
const ITALICS_ALLOWED = [
  ".claude/",
  ".groundwork/",
  "docs/research/",
  "templates/",
  "packages/",
  "evals/",
];

/**
 * @param {{ root?: string, files?: string[], config?: object }} [options] injected by tests
 * @returns {Promise<string[]>} the problems, empty when clean
 */
export async function checkProblems({
  root = path.resolve(import.meta.dirname, ".."),
  files,
  config,
} = {}) {
  // Untracked files count too (not ignored ones), so a link to a new file works before it is staged.
  const list =
    files ??
    execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean);
  // A file deleted in the working tree but not yet staged is still listed by git: judge what is on disk. A file
  // that cannot be read is left out: the sandbox puts unreadable placeholders at protected names while a
  // command runs, and they are no one's files.
  const present = list.filter((file) => readable(path.join(root, file)));
  const tracked = trackedSet(present);
  const problems = [];
  for (const rel of PARITY) {
    const module = await import(pathToFileURL(path.join(root, rel)).href);
    if (typeof module.default !== "function") {
      problems.push(
        `${rel}: a parity module must default-export a function ({ root, config }) => string[]`,
      );
      continue;
    }
    problems.push(
      ...(await module.default({ root, config: config ?? {} })).map(
        (message) => `${rel}: ${message}`,
      ),
    );
  }
  const markdown = new Map();
  for (const src of present.filter(
    (file) =>
      file.endsWith(".md") && !NOT_OURS.some((dir) => file.startsWith(dir)),
  )) {
    markdown.set(src, await readFile(path.join(root, src), "utf8"));
  }
  const anchorCache = new Map();
  const anchorsFor = (rel) => {
    if (!markdown.has(rel)) return null;
    if (!anchorCache.has(rel))
      anchorCache.set(rel, anchorsOf(markdown.get(rel)));
    return anchorCache.get(rel);
  };
  for (const [src, text] of markdown) {
    problems.push(
      ...brokenLinkProblems(src, text, tracked),
      ...brokenAnchorProblems(src, text, anchorsFor),
    );
    if (!ITALICS_ALLOWED.some((dir) => src.startsWith(dir)))
      problems.push(...italicProblems(src, text));
    problems.push(
      ...unclosedFenceProblems(src, text),
      ...alertRunProblems(src, text),
    );
  }
  if (existsSync(path.join(root, "design", "SHA256SUMS")))
    problems.push(...(await shaSumsProblems(path.join(root, "design"))));
  return problems;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let problems;
  try {
    problems = await checkProblems();
  } catch (error) {
    process.stderr.write(`check: ${error.message}\n`);
    process.exit(2);
  }
  for (const problem of problems) process.stdout.write(`  FAIL ${problem}\n`);
  if (problems.length > 0) {
    process.stdout.write(
      `\n${problems.length} problem${problems.length === 1 ? "" : "s"}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(
    "  ok  parity, links, anchors, emphasis, alerts and the design copy all pass\n",
  );
}
