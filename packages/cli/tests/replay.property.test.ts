// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const binDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "bin",
);

interface ReplayLib {
  isNewerVersion(a: string, b: string): boolean;
  diffTrees(
    before: Record<string, string>,
    after: Record<string, string>,
  ): string[];
  normalize(value: unknown, opts?: { dropVersion?: boolean }): unknown;
}

const lib = (await import(
  pathToFileURL(join(binDir, "lib", "replay.mjs")).href
)) as ReplayLib;

const version = fc
  .tuple(fc.nat({ max: 30 }), fc.nat({ max: 30 }), fc.nat({ max: 30 }))
  .map((t) => t.join("."));

const tree = fc.dictionary(
  fc.stringMatching(/^[a-z]{1,4}$/),
  fc.stringMatching(/^[0-9a-f]{1,4}$/),
);

describe("replay properties", () => {
  it("isNewerVersion is antisymmetric", () => {
    fc.assert(
      fc.property(version, version, (a, b) => {
        expect(lib.isNewerVersion(a, b) && lib.isNewerVersion(b, a)).toBe(
          false,
        );
        if (a !== b) {
          expect(lib.isNewerVersion(a, b) || lib.isNewerVersion(b, a)).toBe(
            true,
          );
        }
      }),
    );
  });

  it("diffTrees reports the same paths in either direction", () => {
    fc.assert(
      fc.property(tree, tree, (a, b) => {
        expect(lib.diffTrees(a, b)).toEqual(lib.diffTrees(b, a));
      }),
    );
  });

  it("diffTrees of a tree with itself is empty", () => {
    fc.assert(
      fc.property(tree, (a) => {
        expect(lib.diffTrees(a, a)).toEqual([]);
      }),
    );
  });

  it("normalize is idempotent", () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.boolean(), (value, dropVersion) => {
        const once = lib.normalize(value, { dropVersion });
        expect(lib.normalize(once, { dropVersion })).toEqual(once);
      }),
    );
  });
});
