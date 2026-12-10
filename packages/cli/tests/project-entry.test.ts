// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `projectEntry`, `describeEntry` and `readProjectFile`: the lstat-gated
 * project reads. Real files in a per-test mkdtemp sandbox, except the cases a
 * sandbox cannot produce portably (a non-regular entry, an errno on `lstat`
 * or `readFile`), which wrap the two `node:fs` primitives with a passthrough
 * so a single call can be made to fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as FsModule from "node:fs";
import type { Stats } from "node:fs";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  describeEntry,
  projectEntry,
  readProjectFile,
} from "../src/project-entry.js";
import type { EntryKind } from "../src/project-entry.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>();
  return {
    ...actual,
    lstatSync: vi.fn(actual.lstatSync),
    readFileSync: vi.fn(actual.readFileSync),
  };
});

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "project-entry-"));
});

afterEach(() => {
  vi.mocked(lstatSync).mockReset();
  vi.mocked(readFileSync).mockReset();
  rmSync(root, { recursive: true, force: true });
});

function errno(code: string): Error {
  return Object.assign(new Error(`${code} (message must not leak)`), { code });
}

describe("projectEntry", () => {
  it("answers file for a regular file", () => {
    writeFileSync(join(root, "a.txt"), "x");
    expect(projectEntry(root, "a.txt")).toEqual({ kind: "file" });
  });

  it("answers directory for a directory", () => {
    mkdirSync(join(root, "d"));
    expect(projectEntry(root, "d")).toEqual({ kind: "directory" });
  });

  it("answers symlink for a symlink without following it", () => {
    writeFileSync(join(root, "target.txt"), "x");
    symlinkSync(join(root, "target.txt"), join(root, "link.txt"));
    expect(projectEntry(root, "link.txt")).toEqual({ kind: "symlink" });
  });

  it("answers absent for a missing entry, including under a missing directory", () => {
    expect(projectEntry(root, "nope.txt")).toEqual({ kind: "absent" });
    expect(projectEntry(root, "nodir/nope.txt")).toEqual({ kind: "absent" });
  });

  it("answers absent when a parent component is a file", () => {
    writeFileSync(join(root, "f"), "x");
    expect(projectEntry(root, "f/child")).toEqual({ kind: "absent" });
  });

  it("answers behind-symlink, naming the directory, without looking at the entry", () => {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real/a.txt"), "x");
    symlinkSync(join(root, "real"), join(root, "linked"));
    expect(projectEntry(root, "linked/a.txt")).toEqual({
      kind: "behind-symlink",
      dir: "linked",
    });
  });

  it("answers other for an entry that is none of file, directory or symlink", () => {
    vi.mocked(lstatSync).mockImplementationOnce(
      () =>
        ({
          isSymbolicLink: () => false,
          isFile: () => false,
          isDirectory: () => false,
        }) as unknown as Stats,
    );
    expect(projectEntry(root, "fifo")).toEqual({ kind: "other" });
  });

  it("answers unreadable with the errno code for any failure but absence", () => {
    vi.mocked(lstatSync).mockImplementationOnce(() => {
      throw errno("EACCES");
    });
    expect(projectEntry(root, "a.txt")).toEqual({
      kind: "unreadable",
      code: "EACCES",
    });
  });

  it("answers unreadable with unknown error when the failure carries no errno", () => {
    vi.mocked(lstatSync).mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(projectEntry(root, "a.txt")).toEqual({
      kind: "unreadable",
      code: "unknown error",
    });
  });
});

describe("describeEntry", () => {
  it.each<[EntryKind, string]>([
    [{ kind: "file" }, "x found"],
    [{ kind: "directory" }, "x is a directory, not a file"],
    [{ kind: "symlink" }, "x is a symlink -- not followed"],
    [{ kind: "other" }, "x is not a regular file"],
    [{ kind: "absent" }, "x is missing"],
    [{ kind: "unreadable", code: "EACCES" }, "x could not be checked (EACCES)"],
    [
      { kind: "behind-symlink", dir: "d" },
      "x is behind a symlinked directory (d) -- not followed",
    ],
  ])("words %j as %s", (entry, sentence) => {
    expect(describeEntry("x", entry)).toBe(sentence);
  });

  it("throws on an entry kind it does not know", () => {
    expect(() =>
      describeEntry("x", { kind: "bogus" } as unknown as EntryKind),
    ).toThrowError(/unhandled entry kind/);
  });
});

describe("readProjectFile", () => {
  it("returns the text of a regular file", () => {
    writeFileSync(join(root, "a.txt"), "hello");
    expect(readProjectFile(root, "a.txt")).toEqual({ ok: true, text: "hello" });
  });

  it.each([
    ["a missing file", "nope.txt", "nope.txt is missing"],
    ["a directory", "d", "d is a directory, not a file"],
  ])("refuses %s with the describeEntry reason", (_label, rel, reason) => {
    mkdirSync(join(root, "d"));
    expect(readProjectFile(root, rel)).toEqual({ ok: false, reason });
  });

  it("refuses a symlink without reading it", () => {
    writeFileSync(join(root, "target.txt"), "secret");
    symlinkSync(join(root, "target.txt"), join(root, "link.txt"));
    expect(readProjectFile(root, "link.txt")).toEqual({
      ok: false,
      reason: "link.txt is a symlink -- not followed",
    });
  });

  it("names the errno code, never the error message, when the read fails", () => {
    writeFileSync(join(root, "a.txt"), "x");
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw errno("EACCES");
    });
    const read = readProjectFile(root, "a.txt");
    expect(read).toEqual({
      ok: false,
      reason: "a.txt could not be read (EACCES)",
    });
  });

  it("says unknown error when the read failure carries no errno", () => {
    writeFileSync(join(root, "a.txt"), "x");
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(readProjectFile(root, "a.txt")).toEqual({
      ok: false,
      reason: "a.txt could not be read (unknown error)",
    });
  });
});
