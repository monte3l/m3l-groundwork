#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * PreToolUse blocking (Write|Edit|NotebookEdit|Bash): refuse to write a real secret to disk.
 *
 * CLAUDE.md's Security section requires that no secret or token ever land in
 * source, tests, or fixtures. A CI secret-scanning step is the backstop;
 * this hook is the earlier, write-time block so a credential never reaches
 * the working tree -- where it would linger in git reflog/objects even
 * after a fix.
 *
 * Two independent triggers, both hard-block (exit 2):
 *   1. Path: a dotenv file (`.env`, `.env.local`, ...) -- these are
 *      gitignored secret stores and should never be authored by the agent.
 *      Template variants (`.env.example`/`.sample`/`.template`/`.dist`) are
 *      allowed.
 *   2. Content: a known secret-key assignment carrying a *real* value, or a
 *      recognised high-entropy token/private-key literal. References and
 *      placeholders (`${{ secrets.X }}`, `process.env.X`, `<your-token>`, ...)
 *      are NOT flagged -- the point is to catch values, not names.
 *
 * A Bash command is checked by text only, best effort, and blocked when in doubt. It fails closed: a command
 * that names a dotenv file or holds a secret literal is blocked unless every simple command in it is on a
 * short read-only list (cat, ls, head, tail, wc, grep, rg, echo, printf, pwd, jq, git log|show|diff|status,
 * with no redirect, substitution or heredoc). So a dotenv name in a commit message still blocks. Other rules:
 * a known writer (redirect, tee, cp, mv, dd, install, ln, touch, truncate, rsync, scp, xargs, sed -i,
 * awk -i inplace, find -exec, curl or wget with an output flag, an interpreter with inline code) beside a
 * dotenv name, a command it cannot read completely (unclosed quote, escape, eval, source, a shell) that could
 * write, a write to a target it cannot resolve, and a token literal in the text of a write. A secret is
 * looked for in the command as written and as the shell joins it once the quotes are removed. The message says
 * whether a secret was found or only could not be ruled out. It does not follow substitutions, scripts or
 * wrappers, so it is a backstop, not a sandbox.
 *
 * Detection is deliberately conservative: prefix-anchored token shapes and
 * placeholder exclusion keep false positives off legitimate config/docs
 * (e.g. `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` in a workflow).
 */
import process from "node:process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Exact env-var names whose assigned *value* is a secret we must never
 * persist. A project-specific key can be appended here, which makes the copy
 * custom, so template-sync stops refreshing it.
 */
export const SECRET_KEYS = [
  "NPM_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SESSION_TOKEN",
  "API_KEY",
];

// High-signal literal shapes -- a match is almost certainly a real credential.
const TOKEN_LITERALS = [
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/, // GitHub token: personal, OAuth, user-to-server, server-to-server, refresh
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/, // GitHub fine-grained PAT
  /\bnpm_[A-Za-z0-9]{36}\b/, // npm automation token
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, // PEM private key
];

/**
 * A value is a placeholder/reference, not a real secret, when it defers to an
 * env var or CI secret, or is an obvious dummy. Such values must not be flagged.
 *
 * @param {string} value
 * @returns {boolean}
 */
function isPlaceholderValue(value) {
  const v = value.trim().replace(/^["'`]|["'`]$/g, "");
  if (v.length === 0) return true;
  if (/^[.…]+$/.test(v)) return true; // "..." or an ellipsis: text that elides the value
  // A value that is only a reference to a variable: `${X}`, `$X`, `${{ secrets.X }}`.
  // A lookup call or index is judged by `afterReference`; matching a prefix here
  // would let a real token that merely starts like one through.
  const bare = /^(?:\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*))$/.exec(v);
  if (bare && isRefName(bare[1] ?? bare[2])) return true;
  if (/^\$\{\{[^}]*\}\}$/.test(v)) return true;
  if (/^<.*>$/.test(v)) return true; // <your-token>
  // A dummy is a marker word set off from the rest by a delimiter (or the whole
  // value), such as `your_token_here` or `example-token`. A marker buried inside
  // a longer alphanumeric run (`s3cr3tfakeA1b2...`) is not one.
  if (
    /(?:^|[^A-Za-z0-9])(?:example|placeholder|changeme|your|dummy|fake|redacted|x{3,})(?:[^A-Za-z0-9]|$)/i.test(
      v,
    )
  )
    return true;
  // Too short / low-entropy to be a real token.
  return v.length < 16;
}

/**
 * The value an assignment gives: a quoted string up to its closing quote, else
 * the run up to a space, comma, semicolon or closing bracket. What follows on the
 * line (a comment, the rest of a JSON object, a sentence) is not the value.
 *
 * @param {string} rest the text after the `=` or `:`
 * @returns {string}
 */
function firstValue(rest) {
  const text = rest.trim();
  const quoted = /^(["'`])(.*?)\1/.exec(text);
  if (quoted) return quoted[2];
  // A `${...}` or `$(...)` is one unit, so `${X}<token>` and `$(cmd)<token>` are
  // read to their end, not to the brace or the space. A backtick ends the value:
  // it closes a code span in prose.
  return /^(?:\$\{+[^}]*\}+|\$\([^)]*\)|[^\s,;)\]}`])*/.exec(text)?.[0] ?? "";
}

/**
 * A variable name that reads as a name and not as a value: `NPM_TOKEN`, `npm_config_x`,
 * or a short word. A mixed-case run of letters and digits is a token, not a name.
 */
const isEnvName = (name) =>
  /^[A-Z][A-Z0-9_]*$/.test(name) ||
  (/^[a-z][a-z0-9_]*$/.test(name) && (name.length < 16 || name.includes("_")));

/**
 * Whether `$NAME` or `${NAME}` is a reference to a variable and not a token with a dollar sign in front.
 * The name is short (40 characters at most), does not begin like a token (`ghp_`, `sk-`, `AKIA`, ...), and
 * is an environment variable's name (`isEnvName`) or letters and underscores only (a camelCase name such
 * as `githubTokenForTests`). A run that mixes letters and digits in no pattern is a value.
 */
const isRefName = (name) =>
  name.length <= 40 && !spelledLikeToken(name) && (isEnvName(name) || /^[A-Za-z_]+$/.test(name));

/**
 * Whether a name begins like a token (`ghp_...`, `sk-...`, `npm_...`). A short snake_case name of letters
 * only that happens to start with one (`npm_config_cache`, `sk_live_mode`) is a name, as a token has digits
 * or is longer.
 */
const spelledLikeToken = (name) =>
  TOKEN_PREFIX.test(name) && !(name.length < 30 && /^[A-Za-z]+(?:_[A-Za-z]+)+$/.test(name));

/**
 * The text of a bracketed reference up to and including its `closer` (what is
 * inside may hold a default, so it is read), and what follows it. `quote` is the
 * quote the value opened with, if any: the same quote right after the closer
 * closes the value and is not part of what follows. Returns null when the
 * reference never closes.
 *
 * @param {string} text the text after the opening token
 * @param {string} closer
 * @param {string} quote
 * @returns {{ scan: string, suffix: string } | null}
 */
function through(text, closer, quote) {
  const end = text.indexOf(closer);
  if (end === -1) return null;
  let suffix = text.slice(end + closer.length);
  if (quote !== "" && suffix.startsWith(quote)) suffix = suffix.slice(1);
  return { scan: text.slice(0, end + closer.length), suffix };
}

/**
 * What a reference may be followed by: nothing, a space or a delimiter, or a code
 * span's closing backtick in prose. More value stuck to it (`${X}<token>`,
 * `${X}"<token>"`, `$(cmd)'<token>'`) makes the whole a value, not a lookup.
 */
const endsReference = (suffix) =>
  suffix === "" ||
  /^[\s,;)\]}]/.test(suffix) ||
  (suffix[0] === "`" && (suffix.length === 1 || /[\s:.,;)\]}]/.test(suffix[1])));

/**
 * The literals after a default operator (`|| "x"`, `?? 'x'`, `or "x"`, `| "x"`),
 * however many are chained: what a default looks like once the reference ended.
 */
function defaultLiterals(tail) {
  const found = [];
  let rest = tail;
  for (let m; (m = /^\s*(?:\|\||\?\?|\bor\b|\|)\s*(["'])((?:\\.|(?!\1).)*)\1/.exec(rest)); ) {
    found.push(m[2]);
    rest = rest.slice(m[0].length);
  }
  return found;
}

/**
 * What follows a lookup of the environment on an object or a function: an index
 * (`["X"]`), a call (`("X"`, `.get("X"`, `.fetch("X"`) or a plain `.NAME` property
 * whose name reads as a name. Returns the text after the variable name, where a
 * default would be, or null when it is none of those (so the value is not a
 * lookup at all).
 */
function afterAccess(text, call) {
  // More value glued to an index or a property (`.get-<token>`, `["X"]-<token>`) is not a lookup.
  const ended = (rest) => (rest === "" || /^[\s"'`),;}\]|&?:]/.test(rest) ? rest : null);
  let m;
  if (!call && (m = /^\[\s*(["'])(?:(?!\1).)*\1\s*\]/.exec(text))) return ended(text.slice(m[0].length));
  if (!call && (m = /^\[[^\]"']*\]/.exec(text))) return ended(text.slice(m[0].length));
  if ((m = /^(?:\.(?:get|fetch))?\s*\(\s*(?:(["'])(?:(?!\1).)*\1)?/.exec(text))) return text.slice(m[0].length);
  if (!call && (m = /^\.([A-Za-z_]\w*)(?![\w(])/.exec(text)) && isEnvName(m[1])) return ended(text.slice(m[0].length));
  return null;
}

/**
 * A JavaScript template literal's interpolation that is a reference and not a value: a name or a
 * dotted path of names (`${token}`, `${process.env.NPM_TOKEN}`), or a call of one whose arguments are
 * names and numbers (`${randomToken()}`, `${makeToken(32)}`, `${tokens.make(len, kind)}`). A name has at
 * most 32 characters and a number at most 4 digits. A body outside this grammar (a string, a template, an
 * operator, a `$`, a nested call, a longer name or number) is read as a value (`${X || "<token>"}`,
 * `${fn("<token>")}`, `${a.b.<token>}`).
 */
const JS_INTERPOLATION = (() => {
  // A strict grammar, and nothing else: no `$`, no quote, no operator, no nested `${`, no digit run of five or more.
  const ident = "[A-Za-z_][A-Za-z0-9_]{0,31}";
  const path = `${ident}(?:\\.${ident})*`;
  const arg = `(?:${path}|\\d{1,4})`;
  return new RegExp(`^\\$\\{\\s*(${path})(\\(\\s*(?:${arg}(?:\\s*,\\s*${arg})*)?\\s*\\))?\\s*\\}`);
})();

/**
 * A reference to the environment or a CI secret at the start of `text`:
 *  - null when the value does not start with one (`ENV-<token>`, `getenv-<token>`,
 *    `env.<token>` and `os.environ<token>` are values, not references: the head must
 *    be followed by what a lookup is followed by);
 *  - `{ scan, suffix, after }` when it is one: `scan` is read for any quoted literal (a
 *    default inside the reference), `suffix` is what follows it on the line, and
 *    `after` is everything after the head, which is read for any run that looks
 *    like a secret;
 *  - "unclosed" when a bracketed reference never closes.
 *
 * @param {string} text
 * @param {string} quote the quote the value opened with, or ""
 * @returns {{ scan: string, suffix: string, after: string } | "unclosed" | null}
 */
function afterReference(text, quote) {
  let m;
  const bracket = (opening, closer) => {
    const closed = through(text.slice(opening), closer, quote);
    return closed === null ? "unclosed" : { ...closed, after: text.slice(opening) };
  };
  const plain = (from, scan = text.slice(from)) => ({ scan, suffix: "", after: text.slice(from) });
  if (text.startsWith("${{")) return bracket(3, "}}");
  if ((m = JS_INTERPOLATION.exec(text))) {
    // A JavaScript template literal's `${...}` whose body is only names and numbers holds no literal.
    const closed = through(text.slice(2), "}", quote);
    if (closed === null) return "unclosed";
    // The body matched a strict grammar (see JS_INTERPOLATION): a path of names, optionally called with
    // names and numbers of at most four digits. Each name must also be a name: not spelled like a token and
    // not a run that looks like a secret (16 or more characters of letters and digits). A lone `${NAME}` is
    // judged as `${NAME}` is (`isRefName`); a name inside a path or call may be a short camelCase name with
    // a digit and capitals (`accessToken2`, `sha256Hash`). Otherwise it is no reference and the whole is
    // read as a value.
    const names = `${m[1]}.${m[2] ?? ""}`.split(/[\s.,()]+/).filter((part) => part !== "" && !/^\d+$/.test(part));
    const isName = (part) => !spelledLikeToken(part) && (TOKEN_PREFIX.test(part) || !looksLikeSecretRun(part));
    if (!names.every(isName)) return null;
    if (m[2] === undefined && !m[1].includes(".") && !isRefName(m[1])) return null;
    return { ...closed, after: text.slice(m[0].length) };
  }
  if ((m = /^\$\{([A-Za-z_]\w*)(?=[}:])/.exec(text))) return isRefName(m[1]) ? bracket(m[0].length, "}") : null;
  if (text.startsWith("$(")) return bracket(2, ")");
  if ((m = /^\$([A-Za-z_]\w*)(?=$|[\s"'`),;}\]])/.exec(text))) return isRefName(m[1]) ? plain(m[0].length) : null;
  if ((m = /^(?:secrets|env)\.([A-Za-z_][\w-]*)(?![\w.-])/.exec(text))) return isEnvName(m[1]) ? plain(m[0].length) : null;
  if ((m = /^(?:process\.env|os\.environ|ENV)(?=[[.])/.exec(text))) {
    const scan = afterAccess(text.slice(m[0].length), false);
    return scan === null ? null : plain(m[0].length, scan);
  }
  if ((m = /^(?:os\.getenv|System\.getenv|getenv)(?=\s*\()/.exec(text))) {
    const scan = afterAccess(text.slice(m[0].length), true);
    return scan === null ? null : plain(m[0].length, scan);
  }
  return null;
}

/**
 * A hyphenated identifier made of lowercase words, the way a repository or a package is named
 * (`m3l-output-governor`, `claude-code-plugin`, `m3l-s3-bucket-name`). Every part starts with a letter and is
 * either a plain word (letters only) or a short part that mixes in a digit (`m3l`, `v2`, `s3`: at most four
 * characters), at most two of those, and at least one part is a plain word of three letters or more. A
 * letters-only part of eight or more letters that are all hex digits (`deadbeef`) is not a word. A token is
 * not one: it has a long part that mixes letters and digits (`key-a1b2c3d4e5f6g7h8i9j0`), or groups of them
 * (`ab12-cd34-ef56-gh78`), or a part that starts with a digit (a UUID).
 */
function isHyphenatedName(run) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)+$/.test(run)) return false;
  const parts = run.split("-");
  let mixed = 0;
  for (const part of parts) {
    if (/^[a-z]+$/.test(part)) {
      if (part.length >= 8 && /^[a-f]+$/.test(part)) return false;
    } else if (part.length > 4) {
      return false;
    } else {
      mixed++;
    }
  }
  return mixed <= 2 && parts.some((part) => /^[a-z]{3,}$/.test(part));
}

// Prefixes of credentials that are tokens whatever else they look like. `key-` is taken only when a digit
// follows directly, that is in the part right after the hyphen, so names such as `key-value-store-v2` and
// `key-manager-v2-prod` are not tokens.
const TOKEN_PREFIX = /^(?:gh[pousr]_|github_pat_|npm_|AKIA|ASIA|sk-|sk_|rk_|xox[abprs]-|glpat-|AIza|ya29\.|key-(?=[A-Za-z0-9]*\d))/;

/**
 * Whether a run of characters looks like a secret by the same rules as a plain value
 * (16 or more characters, not a placeholder), narrowed so that text around a reference
 * is not mistaken for one: a token prefix is enough, anything else needs letters and
 * digits, and a path, a URL, or a NAME_LIKE_THIS identifier is not one.
 *
 * @param {string} run
 * @returns {boolean}
 */
function looksLikeSecretRun(run) {
  if (run.length < 16 || !/^[A-Za-z0-9_\-+/=.~]+$/.test(run)) return false;
  if (TOKEN_PREFIX.test(run)) return !isPlaceholderValue(run);
  if (/^(?:[~.]?\/|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/|$))/.test(run)) return false; // a path or a URL
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(run) || /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(run)) return false; // a name
  if (isHyphenatedName(run)) return false; // a repository or package name
  if (!/[A-Za-z]/.test(run) || !/\d/.test(run)) return false;
  return !isPlaceholderValue(run);
}

/**
 * Whether anything in `text`, whatever the structure around it (a literal, a list
 * element, a concatenation, a second argument, a value behind an operator), is a run
 * that looks like a secret once quotes, operators and delimiters are taken away.
 */
function remainderHasSecret(text) {
  return text.split(/[\s"'`,;()[\]{}|&?:<>=!$@#%^*\\]+/).some(looksLikeSecretRun);
}

/** The first value of `rest` and what follows it. */
function valueAndTail(rest) {
  const text = rest.trim();
  const quoted = /^(["'`])(.*?)\1/.exec(text);
  if (quoted) return { value: quoted[2], tail: text.slice(quoted[0].length) };
  const value = firstValue(text);
  return { value, tail: text.slice(value.length) };
}

/**
 * Whether the text after `KEY =` carries a literal secret. A value that is a
 * lookup (`os.environ[...]`, `getenv(...)`, `process.env.X`, `${X}`, `${{ secrets.X }}`)
 * is a placeholder only for the lookup itself: a default is a literal
 * (`os.environ.get("X", "<token>")`, `process.env.X ?? '<token>'`, `${X:-<token>}`,
 * `${X} || "<token>"`), so every quoted string inside the reference, a shell default
 * word and the literals after a default operator are read. A reference with more value
 * stuck to it (`${X}"<token>"`) is that value. Any other value is its first token, and
 * the literals after a default operator that follows it. Whatever the first value is, a
 * placeholder included, the rest of the line is read for a run that looks like a secret.
 *
 * Not read: a second assignment on the line whose value is short or has no digit, and a
 * secret built by concatenation.
 *
 * @param {string} rest the text after the `=` or `:`
 * @returns {boolean}
 */
function valueIsSecret(rest) {
  const text = rest.trim();
  const quote = /^["'`]/.exec(text)?.[0] ?? "";
  const ref = afterReference(text.slice(quote.length), quote);
  if (ref === "unclosed" || ref === null) {
    const { value, tail } = valueAndTail(rest);
    if (!isPlaceholderValue(value) || defaultLiterals(tail).some((literal) => !isPlaceholderValue(literal))) return true;
    // The first value is a placeholder, a reference somewhere in the value (`["${X}", "<token>"]`) or
    // not (`changeme <token>`): no structure is trusted, so the whole of the line is read for a run that
    // looks like a secret.
    return remainderHasSecret(text);
  }
  const shellDefault = /^:?[-=+?]([^}]*)\}/.exec(ref.scan);
  if (shellDefault && !isPlaceholderValue(shellDefault[1])) return true;
  for (const literal of ref.scan.matchAll(/(["'])((?:\\.|(?!\1).)*)\1/g)) {
    if (!isPlaceholderValue(literal[2])) return true;
  }
  if (!endsReference(ref.suffix)) {
    // More value stuck to the reference: judge the glued run, quotes removed.
    const run = ref.suffix.split(/\s/)[0].replace(/["'`]/g, "").replace(/[,;)\]}]+$/, "");
    if (!isPlaceholderValue(run)) return true;
  }
  if (defaultLiterals(ref.suffix).some((literal) => !isPlaceholderValue(literal))) return true;
  // Whatever else follows the reference, in any shape: no structure is trusted.
  return remainderHasSecret(ref.after);
}

/**
 * True when the basename is a real dotenv file (not a committed template).
 *
 * @param {string} filePath
 * @returns {boolean}
 */
export function isEnvFilePath(filePath) {
  const base = path.basename(filePath);
  if (!/^\.env(\.|$)/.test(base)) return false;
  return !/\.(example|sample|template|dist)$/.test(base);
}

/**
 * Scan `content` for secret-key assignments carrying a real value or for a
 * recognised token/private-key literal. Returns a human-readable reason per
 * match (empty array when clean).
 *
 * @param {string} content
 * @returns {string[]}
 */
export function findSecrets(content) {
  const hits = [];

  for (const key of SECRET_KEYS) {
    // KEY = value, KEY: value or KEY => value (env, yaml, toml, ruby, ...), with
    // the key itself optionally quoted ("KEY": "v", 'KEY' = 'v'), in any case. A
    // key in backticks (prose such as `GITHUB_TOKEN`: the pull request) is text
    // about the key, not an assignment.
    const re = new RegExp(`\\b${key}\\b["']?\\s*(?:=>|[:=])\\s*(.+)`, "gi");
    for (const m of content.matchAll(re)) {
      if (valueIsSecret(m[1]))
        hits.push(`${key} assigned a literal value`);
    }
  }

  for (const re of TOKEN_LITERALS) {
    if (re.test(content))
      hits.push(`recognised token/key literal (${re.source})`);
  }

  return hits;
}

// Stands for the quotes removed at one place while a command is read as the shell joins it. A shell command holds no NUL.
const JOIN = "\0";

/**
 * Secrets that are whole only once the shell removes the quotes of a command and joins the parts. Only what
 * a removed quote joined is reported: `findSecrets` has read the raw text, and reading the rest again without
 * its quotes would take ordinary text for a value (`NPM_TOKEN="" ./scripts/a-long-name-2.sh`).
 *
 * @param {string} command
 * @returns {string[]}
 */
function findJoinedSecrets(command) {
  const hits = [];
  const whole = command.replace(/\$?["']/g, "");
  for (const re of TOKEN_LITERALS) {
    if (re.test(whole) && !re.test(command)) hits.push(`recognised token/key literal (${re.source})`);
  }
  // A variable reference ends a run: what is on its two sides is not one literal.
  const marked = command.replace(/\$\{\w+\}|\$\w+/g, " ").replace(/(?:\$?["'])+/g, JOIN);
  for (const key of SECRET_KEYS) {
    const name = key.split("").join(`${JOIN}?`);
    const re = new RegExp(`\\b(${name})\\b${JOIN}?[^\\S\\n]*(?:=>|[:=])(.+)`, "gi");
    for (const [, found, rest] of marked.matchAll(re)) {
      const joinedRun = rest
        .split(/[\s`,;()[\]{}|&?:<>=!$@#%^*\\]+/)
        .map((run) => run.replace(/^\0|\0$/g, ""))
        .some((run) => run.includes(JOIN) && looksLikeSecretRun(run.replaceAll(JOIN, "")));
      if (joinedRun || (found.includes(JOIN) && valueIsSecret(rest.replaceAll(JOIN, "")))) {
        hits.push(`${key} assigned a literal value`);
      }
    }
  }
  return hits;
}

/**
 * Secrets in a Bash command: in its text as written, and as the shell reads it once the quotes are removed.
 *
 * @param {string} command
 * @returns {string[]}
 */
export function findBashSecrets(command) {
  return [...new Set([...findSecrets(command), ...findJoinedSecrets(command)])];
}

/**
 * Combined verdict for a write. Returns the block reasons (empty when allowed).
 *
 * @param {string} filePath
 * @param {string} content
 * @returns {string[]}
 */
export function isSecretWrite(filePath, content) {
  const reasons = [];
  if (isEnvFilePath(filePath)) {
    reasons.push(`writing a dotenv secret file (${path.basename(filePath)})`);
  }
  reasons.push(...findSecrets(content ?? ""));
  return reasons;
}

// ---- Bash: best effort ---------------------------------------------------------------------------------
// A shell cannot be parsed completely here, so this is a text check that blocks when in doubt: a command that
// names a dotenv file and also writes, a command it cannot tokenise that could write, and a token literal in
// the text of a write. It does not follow substitutions, scripts or wrappers.

const TEMPLATE_SUFFIX = /\.(example|sample|template|dist)$/;
const COPY_WRITERS = new Set(["tee", "cp", "mv", "dd", "install", "ln", "touch", "truncate"]);
const CONTENT_WRITERS = new Set(["tee", "dd"]);
// Commands that only read, when the command has no redirect, substitution or heredoc (see readOnlyOnly).
const READ_ONLY = new Set(["cat", "ls", "head", "tail", "wc", "grep", "rg", "echo", "printf", "pwd", "jq"]);
const READ_ONLY_GIT = new Set(["log", "show", "diff", "status"]);
const GIT_OPTIONS = new Set(["--oneline", "--stat", "--name-only", "--name-status", "--shortstat", "--numstat", "-n", "--", "--no-pager"]);
// A flag that makes an otherwise read-only command write or run something.
const WRITING_FLAG = /^(?:--output(?:=|$)|--pre(?:=|$)|--ext-diff|--textconv|--open-files-in-pager)/;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "fish"]);
// `$VAR/name` is a known file name in an unknown directory; any other expansion in a target is a dynamic target.
const KNOWN_DIRECTORY = /^(?:\$\w+|\$\{\w+\})\/[^$`{}*?[\\\s]+$/;

/** Whether any word of `text` is a dotenv file (a name starting `.env`, in any case, that is not a template). */
export function hasDotenvWord(text) {
  return text.split(/[\s=:><|;&()"'`]+/).some((part) => {
    const base = path.basename(part).toLowerCase();
    return base.startsWith(".env") && !TEMPLATE_SUFFIX.test(base);
  });
}

/**
 * Words of a command (quotes removed, no escapes), with `start` true for the first word of each simple command.
 * Returns null when a quote never closes.
 */
function tokenise(command) {
  const words = [];
  let word = null;
  let quote = "";
  let start = true;
  const end = () => {
    if (word !== null) {
      words.push({ text: word, start });
      start = false;
    }
    word = null;
  };
  for (const c of command) {
    if (quote !== "") {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "\n") {
      end();
      start = true;
    } else if (c === " " || c === "\t" || c === "\r") end();
    else word = (word ?? "") + c;
  }
  if (quote !== "") return null;
  end();
  return words;
}

// Words after which the shell still expects a command: reserved words, and commands that run their operands.
const COMMAND_PREFIXES = new Set([
  ..."! if then elif else while until do time command builtin noglob nocorrect".split(" "),
  ..."env sudo nohup nice ionice setsid stdbuf timeout xargs".split(" "),
]);
// Commands that can run their operands as shell code.
const OPERAND_RUNNERS = new Set([
  ..."exec function repeat coproc mapfile readarray compgen complete trap sched zargs emulate zpty".split(" "),
  ..."watch parallel ssh sshpass adb su script flock entr".split(" "),
]);

/**
 * Whether `eval` or `source` is used as the shell builtin, and not as the operand of another command
 * (`find source -name x`, `ls design/source`, `grep -rn source docs`). The word is an operand only after a
 * plain command name that does not run its operands. After anything else (a prefix, an assignment, a
 * redirect, an expansion, an opening brace) it counts as the builtin, so a doubtful command is blocked.
 */
function runsBuiltin(tokens) {
  let operands = false; // a plain command name was read, so the words that follow are its operands
  let unknown = false; // what the words of this simple command do cannot be told
  let previous = "";
  for (const { text, start } of tokens) {
    if (start) {
      operands = false;
      unknown = /[<>]$/.test(previous); // `>&f` and `>|f` are split at the `&` or `|`
    }
    previous = text;
    if (!operands && ["eval", "source"].includes(path.basename(text))) return true;
    if (/^(?:\]\]|\}|do)$|\{$|`/.test(text)) {
      operands = false; // a command can follow: a closed test or block, `for x do`, `{`, `${ `, a backtick
      unknown ||= text.includes("`"); // the word may hold a redirect or a runner (`> f, `ssh)
    } else if (!operands && !unknown) {
      // An option, a number (`timeout 5`), `{}` (`xargs -I {}`) or an assignment leaves the command still to come.
      if (COMMAND_PREFIXES.has(path.basename(text)) || /^(?:-.*|\{\}|\d+[smhd]?|\w+\+?=.*)$/s.test(text)) continue;
      if (/^[\w./@+:~#[-]+$/.test(text) && !OPERAND_RUNNERS.has(path.basename(text))) operands = true;
      else unknown = true;
    }
  }
  return false;
}

/** Whether the text holds a known writer beyond the copy tools. Run on the raw text and on the tokenised words. */
function extraWriter(text) {
  const flag = String.raw`(?:^|\s)`;
  const rules = [
    /\b(?:rsync|scp|xargs)\b/,
    new RegExp(String.raw`\b(?:python[\d.]*|node|perl|ruby|php)\b[^\n;&|]*` + flag + String.raw`(?:-[A-Za-z]*[ceEipr]|--eval|--print|--exec)`),
    new RegExp(String.raw`\bcurl\b[^\n;&|]*` + flag + String.raw`(?:-[A-Za-z]*[oOJ]|--output|--remote-name|--remote-header-name)`),
    new RegExp(String.raw`\bwget\b[^\n;&|]*` + flag + String.raw`(?:-[A-Za-z]*[Oo]|--output-document|--output-file)`),
    /\bawk\b[^\n;&|]*\s-i\s*inplace/,
    /\bfind\b[^\n;&|]*\s-(?:exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls|delete)\b/,
  ];
  return rules.some((r) => r.test(text));
}

/**
 * Whether every simple command of the tokenised command is on the read-only list, with no redirect (other than
 * to /dev/null), no substitution and no heredoc. A null token list is never read-only.
 */
function readOnlyOnly(tokens, command, redirect) {
  if (tokens === null || redirect || /\$\(|`|<<|\$\{?\w/.test(command)) return false;
  let i = 0;
  while (i < tokens.length) {
    const group = [];
    do group.push(tokens[i++].text);
    while (i < tokens.length && !tokens[i].start);
    const [name, sub] = group;
    if (group.some((w) => WRITING_FLAG.test(w))) return false;
    if (name === "git") {
      // Git accepts abbreviated long options, so only an explicit list of options passes.
      if (!READ_ONLY_GIT.has(sub)) return false;
      if (group.slice(2).some((w) => w.startsWith("-") && !GIT_OPTIONS.has(w) && !/^-\d+$/.test(w))) return false;
    } else if (!READ_ONLY.has(name)) return false;
  }
  return true;
}

/**
 * Block reasons for a Bash command (empty when allowed). Best effort, and it blocks when in doubt.
 *
 * @param {string} command
 * @returns {string[]}
 */
export function isSecretBash(command) {
  const tokens = tokenise(command);
  const words = tokens?.map((t) => t.text) ?? [];
  const names = words.map((w) => path.basename(w));
  // A redirect that is not a descriptor copy (`2>&1`) or a write to /dev/null.
  const text = command.replace(/\d*>&(?:\d+|-)(?=$|[\s;&|()<>])|\d*>>?\s*\/dev\/null(?=$|[\s;&|()<>])/g, " ");
  const redirect = text.includes(">");
  const untokenisable = tokens === null || /\$'/.test(command) || /\\/.test(command);
  // The words are checked, and so is the raw text: tokenising never weakens a check (the results are ORed).
  const RAW_WRITER = /\b(?:tee|cp|mv|dd|install|ln|touch|truncate)\b/;
  const rawSedInPlace = /\bsed\b/.test(command) && /(?:^|\s)(?:-[A-Za-z]*i|--in-place(?:=|\b))/.test(command);
  const sedInPlace = rawSedInPlace || (names.includes("sed") && words.some((w) => /^-[A-Za-z]*i|^--in-place(?:=|$)/.test(w)));
  const writer =
    RAW_WRITER.test(command) || names.some((n) => COPY_WRITERS.has(n)) || sedInPlace || extraWriter(command) || extraWriter(words.join(" "));
  const contentWrite = redirect || sedInPlace || /\b(?:tee|dd)\b/.test(command) || names.some((n) => CONTENT_WRITERS.has(n));
  const dotenv = hasDotenvWord(command) || words.some(hasDotenvWord);
  const secrets = findBashSecrets(command);
  const reasons = [];
  if (dotenv && tokens?.some((t) => t.start && /[$`]/.test(t.text))) reasons.push("a dotenv file named in a command whose name is built by an expansion");
  if (dotenv && (redirect || writer)) reasons.push("a command that names a dotenv file and writes");
  // Fail closed: a dotenv name or a secret literal is allowed only in a command made of read-only commands.
  // The reason names what was seen, because the message says whether a secret was found.
  if ((dotenv || secrets.length > 0) && !readOnlyOnly(tokens, command, redirect)) {
    const seen = secrets.length > 0 ? "holds a secret" : "names a dotenv file";
    reasons.push(`a command that ${seen} and is not made only of read-only commands`);
  }
  if (dotenv && (/\$\(|`|<<(?!<)/.test(command))) reasons.push("a dotenv file named in a command with a substitution or heredoc");
  // A shell with -c, eval, source, `.` and env -S run text this guard does not read: blocked whatever else is visible.
  const runsText =
    tokens === null
      ? /(?:^|[\s;&|(])(?:eval|source)\s|\b(?:sh|bash|zsh|dash|ksh|ash|fish)\b[^\n]*\s-[A-Za-z]*c|--split-string/.test(command)
      : runsBuiltin(tokens) ||
        tokens.some((t) => t.start && t.text === ".") ||
        (names.some((n) => SHELLS.has(n)) && words.some((w) => /^-[A-Za-z]*c/.test(w))) ||
        words.some((w) => w === "--split-string" || w.startsWith("--split-string=")) ||
        (names.includes("env") && words.some((w) => /^-[A-Za-z]*S/.test(w)));
  if (runsText) reasons.push("a shell -c, eval, source, . or env -S: it runs text the guard does not read");
  // A command it cannot tokenise is blocked outright when it names a dotenv file, holds a secret, or mentions a writer.
  if (untokenisable && (dotenv || secrets.length > 0 || /\b(?:sed|tee|dd|cp|mv|install|ln|touch|truncate)\b/.test(command))) {
    const seen = secrets.length > 0 ? "holds a secret" : dotenv ? "names a dotenv file" : "names a writer (cp, mv, sed, tee, install, ...)";
    reasons.push(`a command the guard cannot tokenise (unclosed quote, escape, $'..') that ${seen}`);
  }
  // A shell script or an unreadable command (unclosed quote, escape) is blocked when it could write.
  const shellScript = tokens !== null && names.some((n) => SHELLS.has(n));
  if ((untokenisable || shellScript) && (dotenv || redirect || writer)) {
    reasons.push("a command the guard cannot read completely (unclosed quote, escape, shell) that could write");
  }
  if (/<<(?!<)/.test(command) && (dotenv || redirect || writer)) reasons.push("a heredoc in a command that could write");
  // A target built by an expansion, a glob or a brace list: its name cannot be read.
  if (redirect || writer) {
    const dynamic = (target) => /[$`{*?[]/.test(target) && !KNOWN_DIRECTORY.test(target);
    const targets = [...text.matchAll(/(?:&>>?|\d*>>?\|?&?)[ \t]*([^\s;&|()<>]+)/g)].map((m) => m[1].replace(/["']/g, ""));
    for (let i = 0; i < words.length; i++) {
      if (COPY_WRITERS.has(names[i]) || (names[i] === "sed" && sedInPlace)) {
        for (const w of words.slice(i + 1)) if (!w.startsWith("-") || w.startsWith("of=")) targets.push(w.replace(/^of=/, ""));
        break;
      }
    }
    if (targets.some(dynamic)) reasons.push("a write target the guard cannot resolve (expansion or glob)");
  }
  // With a secret found, say which, whatever blocked the command.
  if (contentWrite || reasons.length > 0) reasons.push(...secrets);
  return reasons;
}

// A plugin's copy stands down outside a groundwork project and where the
// project registers its own copy (lib/hook-context.mjs). The helper is loaded
// here, not imported: the template sync can refresh this file into a repository
// with no .claude/hooks/lib/, and a static import would then crash the hook and,
// under onFailure: "block", refuse every call. A plugin always ships lib/, so a
// copy without it is a project's own copy, which never stands down.
async function pluginSkipReason(input) {
  let lib = null;
  let why = "no pluginSkipReason export";
  try {
    lib = await import("./lib/hook-context.mjs");
  } catch (error) {
    why = error instanceof Error ? error.message : String(error);
  }
  if (typeof lib?.pluginSkipReason !== "function") {
    if (process.env.CLAUDE_PLUGIN_ROOT) {
      process.stderr.write(`[guard-secret-writes] lib/hook-context.mjs is missing or unreadable (${why}); running as a project's copy.\n`);
    }
    return null;
  }
  return lib.pluginSkipReason(import.meta.url, input);
}

// Kept as a duplicated, self-contained block in every hook file rather than
// imported from a shared helper -- each hook stays a single independent
// file, which keeps this project's hook count easy to reason about against
// CLAUDE.md's hook budget. `import.meta.url` is symlink-resolved but
// `process.argv[1]` is not, so comparing them directly would be false under
// a symlinked invocation path -- and the guard below would then never run,
// i.e. silently fail open (exit 0) instead of blocking.
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

// Main execution -- only run when invoked directly, not when imported for testing.
if (isEntryPoint()) {
  const raw = await readStdin();
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    input = null;
  }
  // Before the payload check, so a plugin's copy outside a groundwork project
  // does nothing at all; the cwd then falls back to this process's own.
  if ((await pluginSkipReason(input)) !== null) process.exit(0);
  // A payload that cannot be read cannot be judged, so fail closed. The hook is
  // registered with onFailure: "block", which covers a crash but not a
  // deliberate exit 0, and exit 0 means allow.
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    process.stderr.write("[guard-secret-writes] could not read the hook payload; blocking.\n");
    process.exit(2);
  }

  // A notebook edit names its file `notebook_path` and carries `new_source`.
  const ti = input.tool_input ?? {};
  if (typeof ti.command === "string" && ti.file_path === undefined && ti.notebook_path === undefined) {
    const bashReasons = isSecretBash(ti.command);
    if (bashReasons.length === 0) process.exit(0);
    const list = bashReasons.map((r) => `  - ${r}`).join("\n");
    process.stderr.write(
      findBashSecrets(ti.command).length > 0
        ? `\
[guard-secret-writes] Blocked Bash command that holds a secret:
${list}

Secrets and tokens must never be written to the working tree. Use an env var
reference, and keep real dotenv files out of the repo (author .env.example).
`
        : `\
[guard-secret-writes] Blocked Bash command: no secret was found, but the guard cannot rule one out:
${list}

Split the command into plain steps with literal paths, one call each, or change
the file with the Write or Edit tool. A real dotenv file is never written here:
author .env.example instead.
`,
    );
    process.exit(2);
  }
  const filePath = ti.file_path ?? ti.notebook_path ?? "";
  if (typeof filePath !== "string" || filePath.length === 0) process.exit(0);

  // Content by field presence (Write -> content, Edit -> new_string, NotebookEdit
  // -> new_source), matching the sibling-hook convention so the guard stays live
  // if tool_name is absent.
  const content =
    typeof ti.content === "string"
      ? ti.content
      : typeof ti.new_string === "string"
        ? ti.new_string
        : typeof ti.new_source === "string"
          ? ti.new_source
          : "";

  const reasons = isSecretWrite(filePath, content);
  if (reasons.length === 0) process.exit(0);

  process.stderr.write(`\
[guard-secret-writes] Blocked write to ${filePath}:
${reasons.map((r) => `  - ${r}`).join("\n")}

Secrets and tokens must never be written to the working tree -- they persist in
git objects/reflog even after removal. Use a CI secret or an env var reference
instead of a literal value, and keep real dotenv files out of the repo (.env*
is gitignored; author .env.example with placeholders).
`);
  process.exit(2);
}
