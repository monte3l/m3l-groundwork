// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The checks the docs kit's `--check` made on this repository's Markdown and design copy that do not need a
 * site (tracker: M3L-298). `bin/check.mjs` runs them. Nothing here prints. Copied from monte3l/.github's
 * `bin/lib/markdown-checks.mjs`; a fix there belongs here too.
 *
 * - A relative link must point at a file or folder the repository has, and a link with any scheme but
 *   `http`, `https` or `mailto` is a problem. The kit checked links on the built site; this checks them in the
 *   Markdown, which is what GitHub shows.
 * - A link to `#heading` or `other.md#heading` must name a heading that exists (GitHub's anchors).
 * - No italic emphasis (m3l-design's Markdown rules: bold, never italics).
 * - No code fence left open, which would hide the rest of the file from the checks above.
 * - At most two GitHub alerts in a row (m3l-design's Markdown rules).
 * - The vendored design copy matches its `SHA256SUMS`, while the repository still has one.
 *
 * The anchor, italic, alert and checksum rules are the kit's own (`source/docs-kit/lib/`, MIT, same owners).
 * Its footnote rules are not carried over: no Markdown file here has a footnote.
 */
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

/** Markdown without its HTML comments; the line count stays the same. */
export function withoutComments(markdown) {
  return markdown.replace(/<!--[\s\S]*?-->/g, (comment) =>
    comment.replace(/[^\n]/g, " "),
  );
}

/** Markdown without a leading YAML frontmatter block. */
export function withoutFrontmatter(markdown) {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  return match
    ? "\n".repeat(match[0].split("\n").length - 1) +
        markdown.slice(match[0].length)
    : markdown;
}

/**
 * Markdown with HTML comments, fenced code blocks and inline code replaced by blank space, so a link or an
 * emphasis in them is not read. An indented code block is not recognised: it is rare here, and telling one from
 * a list item's continuation needs a full parser.
 */
export function withoutCode(markdown) {
  const lines = withoutComments(markdown).split("\n");
  const { code } = fences(lines);
  return lines
    .map((line, i) =>
      code[i]
        ? ""
        : line.replace(/(`+)[\s\S]*?\1/g, (span) => " ".repeat(span.length)),
    )
    .join("\n");
}

/**
 * Which lines belong to a fenced code block, fence lines included, the way CommonMark closes one: a fence of
 * the same character at least as long as the opening one. `unclosed` is the line of a fence never closed.
 *
 * @param {string[]} lines
 * @returns {{ code: boolean[], unclosed: number | null }}
 */
export function fences(lines) {
  const code = [];
  let fence = null;
  let openedAt = null;
  lines.forEach((line, i) => {
    // Any indent: a fence inside a nested list item sits deeper than three spaces. A backtick line whose info
    // string holds a backtick is inline code, not a fence (CommonMark).
    let marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker && !fence && marker[1][0] === "`" && marker[2].includes("`"))
      marker = null;
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        line.trim() === marker[1]
      )
        fence = null;
      code.push(true);
    } else if (marker) {
      fence = marker[1];
      openedAt = i + 1;
      code.push(true);
    } else {
      code.push(false);
    }
  });
  return { code, unclosed: fence ? openedAt : null };
}

/** A fence never closed hides the rest of the file from every other check, so it is a problem itself. */
export function unclosedFenceProblems(src, markdown) {
  const { unclosed } = fences(withoutComments(markdown).split("\n"));
  return unclosed === null
    ? []
    : [`${src}:${unclosed}: a code fence that is never closed`];
}

/** Every link target in the Markdown outside code: inline `[text](target)` and definitions `[ref]: target`. */
export function linkTargets(markdown) {
  const text = withoutCode(markdown);
  const targets = [];
  // A destination may hold one level of balanced parentheses, as in `a_(b).md`; a title takes "", '' or ().
  const title = String.raw`(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?`;
  const inline = new RegExp(
    String.raw`\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))${title}\s*\)`,
    "g",
  );
  for (const match of text.matchAll(inline)) targets.push(match[1] ?? match[2]);
  // A definition `[ref]: target`, but not a footnote `[^1]: text`.
  const definition = new RegExp(
    String.raw`^\s{0,3}\[(?!\^)[^\]]+\]:\s*<?(\S+?)>?${title}\s*$`,
    "gm",
  );
  for (const match of text.matchAll(definition)) targets.push(match[1]);
  return targets;
}

/**
 * Text as GitHub reads it for a heading's anchor: links and emphasis markers dropped, code unwrapped last so
 * an underscore in it stays. `_x_` is emphasis only between non-word characters, as in `italicProblems`.
 */
function flatten(text) {
  const spans = [];
  return (
    text
      // A private-use character marks each code span while the markers around it are dropped; Biome refuses a
      // control character such as NUL in a regular expression.
      .replace(/`([^`]+)`/g, (_, inner) => `${spans.push(inner) - 1}`)
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\*\*([^*]+?)\*\*/g, "$1")
      .replace(/(?<![\w_])__([^_]+?)__(?![\w_])/g, "$1")
      .replace(/\*([^*]+?)\*/g, "$1")
      .replace(/(?<![\w_])_([^_]+?)_(?![\w_])/g, "$1")
      .replace(/(\d+)/g, (_, n) => spans[Number(n)])
  );
}

/**
 * GitHub's heading anchor: lowercase, keep letters, numbers, marks, `_`, `-` and spaces, then each space
 * becomes a hyphen, runs not collapsed. The kit's `slugifyHeading`.
 */
export function slugifyHeading(text) {
  return flatten(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
}

/** Every anchor a Markdown file has: its ATX headings, numbered on a repeat as GitHub does, and HTML ids. */
export function anchorsOf(markdown) {
  const anchors = new Set();
  const seen = new Map();
  const lines = withoutComments(withoutFrontmatter(markdown)).split("\n");
  const { code } = fences(lines);
  for (const [i, line] of lines.entries()) {
    if (code[i]) continue;
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const base = slugifyHeading(heading[2].trim());
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      anchors.add(count === 0 ? base : `${base}-${count}`);
    }
    for (const id of line.matchAll(/<[a-z][^>]*\s(?:id|name)="([^"]+)"/gi))
      anchors.add(id[1]);
  }
  return anchors;
}

/**
 * Links to a heading that does not exist: `#anchor` in the same file, or `other.md#anchor` in another tracked
 * Markdown file. A fragment on any other file (`script.sh#L10`) is GitHub's line link and is not checked.
 *
 * @param {string} src
 * @param {string} markdown
 * @param {(rel: string) => Set<string> | null} anchorsFor the anchors of a tracked Markdown file, or null
 * @returns {string[]}
 */
export function brokenAnchorProblems(src, markdown, anchorsFor) {
  const problems = [];
  for (const target of linkTargets(markdown)) {
    if (
      /^[a-z][a-z0-9+.-]*:/i.test(target) ||
      target.startsWith("//") ||
      !target.includes("#")
    )
      continue;
    const [file, fragment] = [
      target.slice(0, target.indexOf("#")).split("?")[0],
      target.slice(target.indexOf("#") + 1),
    ];
    if (fragment === "") continue;
    const rel =
      file === ""
        ? src
        : file.startsWith("/")
          ? file.slice(1)
          : path.posix.normalize(
              path.posix.join(path.posix.dirname(src), file),
            );
    if (!rel.endsWith(".md")) continue;
    const anchors = anchorsFor(rel);
    let wanted = fragment;
    try {
      wanted = decodeURIComponent(fragment);
    } catch {
      // a stray % is a literal character
    }
    if (anchors && !anchors.has(wanted.toLowerCase()) && !anchors.has(wanted)) {
      problems.push(`${src}: the link ${target} names no heading of ${rel}`);
    }
  }
  return problems;
}

/**
 * Italic emphasis, which m3l-design's Markdown rules forbid (bold, never italics). The kit's rule: `*x*` with
 * no space inside either marker, and `_x_` only between non-word characters, so `snake_case` and a wildcard
 * such as `a-* and b-*` stay literal. Bold is removed first.
 *
 * @param {string} src
 * @param {string} markdown
 * @returns {string[]}
 */
export function italicProblems(src, markdown) {
  const problems = [];
  const text = withoutCode(withoutFrontmatter(markdown))
    // A link's destination, a link definition, an HTML tag or autolink and a bare URL are not prose.
    .replace(/\]\([^)]*\)/g, "]()")
    .replace(/^\s{0,3}\[(?!\^)[^\]]+\]:.*$/gm, "")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ")
    .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
    .replace(/(?<![\w_])__([^_\n]+?)__(?![\w_])/g, "$1");
  text.split("\n").forEach((line, index) => {
    for (const span of line.matchAll(
      /\*(?![\s*])([^*\n]+?)(?<![\s*])\*|(?<![\w_])_([^_\n]+?)_(?![\w_])/g,
    )) {
      problems.push(
        `${src}:${index + 1}: italic emphasis ${span[0]} (use **bold** instead)`,
      );
    }
  });
  return problems;
}

/**
 * Relative links that point at nothing the repository tracks.
 *
 * @param {string} src the Markdown file, relative to the repository root
 * @param {string} markdown
 * @param {Set<string>} tracked every tracked path, and every folder that holds one
 * @returns {string[]}
 */
export function brokenLinkProblems(src, markdown, tracked) {
  const problems = [];
  for (const target of linkTargets(markdown)) {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1].toLowerCase();
    if (scheme !== undefined) {
      // The kit's rule: only a web or mail link leaves the repository; `javascript:`, `data:`, `file:` never do.
      if (!["http", "https", "mailto"].includes(scheme))
        problems.push(`${src}: the link ${target} uses the ${scheme}: scheme`);
      continue;
    }
    if (target.startsWith("#") || target.startsWith("//")) continue;
    let file = target.split("#")[0].split("?")[0];
    try {
      file = decodeURIComponent(file);
    } catch {
      // a stray % is a literal character
    }
    const resolved = file.startsWith("/")
      ? file.slice(1)
      : path.posix.normalize(path.posix.join(path.posix.dirname(src), file));
    const clean = resolved.replace(/\/+$/, "");
    if (clean === "" || clean === ".") continue;
    if (clean.startsWith("../")) {
      problems.push(`${src}: the link ${target} leaves the repository`);
    } else if (!tracked.has(clean)) {
      problems.push(
        `${src}: the link ${target} points at ${clean}, which the repository does not have`,
      );
    }
  }
  return problems;
}

/** Every tracked path and every folder above one, as a set. */
export function trackedSet(files) {
  const set = new Set();
  for (const file of files) {
    set.add(file);
    for (
      let dir = path.posix.dirname(file);
      dir !== "." && !set.has(dir);
      dir = path.posix.dirname(dir)
    )
      set.add(dir);
  }
  return set;
}

/**
 * More than two GitHub alerts in a row is noise: the Markdown rules cap it at two. Alerts count as a run while
 * only blank lines separate them.
 *
 * @param {string} src
 * @param {string} markdown
 * @returns {string[]}
 */
export function alertRunProblems(src, markdown) {
  const problems = [];
  let run = 0;
  let inAlert = false;
  const lines = markdown.split("\n");
  const { code } = fences(lines);
  for (const [i, line] of lines.entries()) {
    if (code[i]) continue;
    if (/^> \[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/.test(line)) {
      run += 1;
      inAlert = true;
      if (run === 3)
        problems.push(`${src}: more than two GitHub alerts in a row`);
    } else if (/^>/.test(line) && inAlert) {
      // the alert's body
    } else if (line.trim() === "") {
      inAlert = false;
    } else {
      run = 0;
      inAlert = false;
    }
  }
  return problems;
}

async function listFiles(root, rel) {
  const out = [];
  for (const entry of await readdir(path.join(root, rel), {
    withFileTypes: true,
  })) {
    const child = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(root, child)));
    else out.push(child);
  }
  return out;
}

/**
 * The design copy byte for byte against its `SHA256SUMS`, and no file under `source/` missing from it.
 *
 * @param {string} designDirAbs
 * @returns {Promise<string[]>}
 */
export async function shaSumsProblems(designDirAbs) {
  let text;
  try {
    text = await readFile(path.join(designDirAbs, "SHA256SUMS"), "utf8");
  } catch (error) {
    return [`design: cannot read SHA256SUMS: ${error.message}`];
  }
  const sums = new Map();
  for (const line of text.split("\n")) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match) sums.set(match[2], match[1]);
  }
  const problems = [];
  for (const [file, digest] of sums) {
    let bytes;
    try {
      bytes = await readFile(path.join(designDirAbs, file));
    } catch {
      problems.push(`design: SHA256SUMS lists ${file}, which does not exist`);
      continue;
    }
    if (createHash("sha256").update(bytes).digest("hex") !== digest) {
      problems.push(
        `design: ${file} does not match SHA256SUMS (hand-edited? re-sync with sync-design.sh)`,
      );
    }
  }
  let onDisk;
  try {
    onDisk = await listFiles(designDirAbs, "source");
  } catch {
    return [...problems, "design: source/ is missing"];
  }
  for (const file of onDisk)
    if (!sums.has(file))
      problems.push(`design: ${file} is not listed in SHA256SUMS`);
  return problems;
}
