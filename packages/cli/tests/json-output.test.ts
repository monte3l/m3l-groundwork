// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * `serializeJson`: stringifies a public `--json` document, converting every
 * failure into an Error that names the command.
 */

import { afterEach, describe, expect, test, vi } from "vitest";

import { serializeJson } from "../src/json-output.js";

const COMMAND = "--check-update";
const MESSAGE = `could not serialize the ${COMMAND} JSON document`;

function capture(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("serializeJson", () => {
  test("returns two-space JSON without a trailing newline", () => {
    const doc = { a: 1, b: ["x", { c: null }] };
    const out = serializeJson(COMMAND, doc);
    expect(out).toBe(JSON.stringify(doc, null, 2));
    expect(out.endsWith("\n")).toBe(false);
  });

  test("throws naming the command, with a TypeError cause, for a BigInt", () => {
    const thrown = capture(() => serializeJson(COMMAND, { n: 1n }));
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(MESSAGE);
    expect((thrown as Error).cause).toBeInstanceOf(TypeError);
  });

  test("throws naming the command, with a TypeError cause, for a cyclic structure", () => {
    const doc: Record<string, unknown> = {};
    doc["self"] = doc;
    const thrown = capture(() => serializeJson(COMMAND, doc));
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(MESSAGE);
    expect((thrown as Error).cause).toBeInstanceOf(TypeError);
  });

  test("chains the original error when toJSON throws", () => {
    const original = new Error("toJSON exploded");
    const doc = {
      toJSON() {
        throw original;
      },
    };
    const thrown = capture(() => serializeJson(COMMAND, doc));
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(MESSAGE);
    expect((thrown as Error).cause).toBe(original);
  });

  test.each([
    ["toJSON returning undefined", { toJSON: () => undefined }],
    ["a bare function", () => 1],
    ["a bare symbol", Symbol("s")],
    ["undefined", undefined],
  ])("throws without a cause for %s", (_name, doc) => {
    const thrown = capture(() => serializeJson(COMMAND, doc));
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(MESSAGE);
    expect((thrown as Error).cause).toBeUndefined();
  });

  test("prints nothing, on success or failure", () => {
    const log = vi.spyOn(console, "log").mockReturnValue();
    const err = vi.spyOn(console, "error").mockReturnValue();
    serializeJson(COMMAND, { ok: true });
    capture(() => serializeJson(COMMAND, { n: 1n }));
    expect(log).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
  });
});
