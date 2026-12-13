// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * Differential fuzzing of toolchain/grade.ts against its emitted plain-JS
 * twin, templates/core/bin/lib/toolchain-rules.mjs. toolchain-parity.test.ts
 * asserts identical grades for a hand-picked set of fixtures; this file
 * EXTENDS that guarantee with generated project trees (each file independently
 * present or absent, a structured variant or fuzzed text) rather than
 * duplicating or weakening it. Change a rule in one implementation, change
 * the other in the same commit.
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gradeToolchain } from "../../src/toolchain/grade.js";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(
  here,
  "..",
  "..",
  "..",
  "..",
  "templates",
  "core",
  "bin",
  "lib",
);

interface EmittedRules {
  gradeToolchain: (rootDir: string) => unknown;
}

const emitted = (await import(
  pathToFileURL(join(libDir, "toolchain-rules.mjs")).href
)) as EmittedRules;

/** Reduces to plain JSON so both grades compare structurally. */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

/** A project tree: relative path -> file content (absent files are omitted). */
type Tree = Record<string, string>;

const fuzzText = fc.string({ maxLength: 40 });

/** A file's content: absent, a structured variant, or fuzzed text. */
function fileArb(
  variants: fc.Arbitrary<string>,
): fc.Arbitrary<string | undefined> {
  return fc.oneof(
    { weight: 2, arbitrary: fc.constant(undefined) },
    { weight: 5, arbitrary: variants },
    { weight: 1, arbitrary: fuzzText },
  );
}

const jsLikeArb = fc.oneof(
  fc.string({ maxLength: 60 }),
  fc.string({ maxLength: 30 }).map((s) => `// ${s}\n${s}`),
  fc.string({ maxLength: 30 }).map((s) => `/* ${s} */ ${s}`),
  fc.string({ maxLength: 30 }).map((s) => `{ "ignores": ["${s}"] }`),
  fc.constantFrom(
    "export default [];",
    'import x from "y";\nexport default [x];',
    "{ oops",
    "const a = { b: 1 };",
    "",
    "export default [\n  { ignores: ['dist/**', 'coverage/**'] },\n];\n",
    'export default [{ ignores: ["dist/**", "bin/**"] }];\n',
    "export default [ { ignores: ['a//b', 'c/*d'] } ]; // trailing\n",
    'import tseslint from "typescript-eslint";\nexport default tseslint.config({ languageOptions: { parserOptions: { projectService: true } } }, { files: ["bin/**/*.mjs"] });\n',
    "/* ignores: ['bin/**'] */\nexport default [];\n",
    "export default { test: {} };\n",
    "export default { test: { coverage: { thresholds: { lines: 90 } } } };\n",
  ),
);

const compilerOptionsArb = fc.record(
  {
    strict: fc.boolean(),
    noUncheckedIndexedAccess: fc.boolean(),
    exactOptionalPropertyTypes: fc.boolean(),
    module: fc.constantFrom("nodenext", "node16", "commonjs", "esnext"),
    moduleResolution: fc.constantFrom(
      "nodenext",
      "node16",
      "node",
      "bundler",
      "classic",
    ),
    target: fc.constantFrom("es2015", "es2022", "esnext", "ES5"),
    baseUrl: fc.constantFrom(".", "./src"),
    outFile: fc.constant("out.js"),
    ignoreDeprecations: fc.constantFrom("5.0", "6.0"),
    verbatimModuleSyntax: fc.boolean(),
    isolatedDeclarations: fc.boolean(),
  },
  { requiredKeys: [] },
);

const extendsArb = fc.oneof(
  fc.constant("./tsconfig.base.json"),
  fc.constant("./missing.json"),
  fc.constant("@acme/tsconfig"),
  fc.constantFrom(
    ["./tsconfig.base.json", "./missing.json"],
    ["@acme/tsconfig", "./tsconfig.base.json"],
    ["./tsconfig.base.json"],
  ),
);

const tsconfigArb = fc.oneof(
  fc
    .record(
      { compilerOptions: compilerOptionsArb, extends: extendsArb },
      { requiredKeys: [] },
    )
    .map((o) => JSON.stringify(o)),
  fc.constantFrom("{oops", "", "[]", '// c\n{ "compilerOptions": {} }'),
);

const nodeVersionArb = fc.oneof(
  fc.constantFrom("20\n", "26\n", "22.13.0\n", "lts/*", "", "v24"),
  fuzzText,
);

const scriptsArb = fc.dictionary(
  fc.constantFrom("build", "lint", "test", "verify", "typecheck", "x"),
  fc.oneof(
    fc.constantFrom(
      "tsc -b",
      "eslint .",
      "vitest run",
      "pnpm run build",
      "pnpm run nope",
      "node bin/verify.mjs",
      "node bin/gone.mjs",
      "node bin/script.mjs",
    ),
    fuzzText,
  ),
  { maxKeys: 5 },
);

const packageJsonArb = fc.oneof(
  fc
    .record(
      {
        scripts: scriptsArb,
        engines: fc.record(
          { node: fc.constantFrom(">=24", ">=22.13", "20", "*") },
          { requiredKeys: [] },
        ),
        devDependencies: fc.dictionary(
          fc.constantFrom("typescript", "eslint", "vitest", "@types/node"),
          fc.constantFrom("^5.4.0", "^8.57.0", "*", "^20.0.0", "^26.0.0"),
        ),
      },
      { requiredKeys: [] },
    )
    .map((o) => JSON.stringify(o)),
  fc.constantFrom("{oops", "[]", "null"),
);

const stepArb = fc
  .record(
    {
      id: fc.constantFrom("lint", "x", "y", "test"),
      group: fc.constantFrom("lint", "test", "ship", "build"),
      cmd: fc.constantFrom(
        ["pnpm", "lint"],
        ["pnpm", "run", "nope"],
        ["pnpm", "run", "build"],
        ["node", "bin/gone.mjs"],
        ["node", "bin/script.mjs"],
      ),
    },
    { requiredKeys: ["id", "cmd"] },
  )
  .map(
    (s) =>
      `  { id: "${s.id}", ${s.group === undefined ? "" : `group: "${s.group}", `}name: "N", cmd: ${JSON.stringify(s.cmd)} },`,
  );

const verifyStepsArb = fc.oneof(
  fc
    .tuple(
      fc.subarray(["lint", "test", "build"]),
      fc.array(stepArb, { maxLength: 4 }),
    )
    .map(
      ([groups, steps]) =>
        `export const GROUPS = ${JSON.stringify(groups)};\nexport const CORE_STEPS = [\n${steps.join("\n")}\n];\n`,
    ),
  jsLikeArb,
);

const lanesArb = fc
  .array(
    fc.oneof(
      fc
        .constantFrom("lint", "test", "ship", "build")
        .map((g) => `      run: node bin/verify.mjs --group ${g}`),
      fc
        .constantFrom("lint", "x", "y")
        .map((s) => `      - run: node bin/verify.mjs --step ${s}`),
      fc
        .constantFrom("lint", "ship")
        .map((g) => `# node bin/verify.mjs --group ${g}`),
      fc
        .constantFrom("lint", "ship")
        .map((g) => `      run: node bin/verify.mjs --group ${g} # note`),
      fuzzText.map((s) => `      run: ${s.replace(/\n/g, " ")}`),
    ),
    { maxLength: 4 },
  )
  .map((lines) => `jobs:\n  a:\n    steps:\n${lines.join("\n")}\n`);

const treeArb: fc.Arbitrary<Tree> = fc
  .record({
    "package.json": fileArb(packageJsonArb),
    ".node-version": fileArb(nodeVersionArb),
    "tsconfig.json": fileArb(tsconfigArb),
    "tsconfig.base.json": fileArb(tsconfigArb),
    "tsconfig.build.json": fileArb(tsconfigArb),
    "node_modules/@acme/tsconfig/tsconfig.json": fileArb(tsconfigArb),
    "eslint.config.js": fileArb(jsLikeArb),
    ".eslintrc.json": fileArb(fc.constantFrom("{}", "{oops")),
    "vitest.config.ts": fileArb(jsLikeArb),
    "bin/lib/verify-steps.mjs": fileArb(verifyStepsArb),
    "bin/lib/verify-steps.packs.json": fileArb(
      fc.constantFrom("{oops", "{}", '{"packs":[]}', "[]"),
    ),
    "bin/script.mjs": fileArb(fc.constant("// a script\n")),
    "lefthook.yml": fileArb(
      lanesArb.map((l) => `pre-push:\n  commands:\n${l}`),
    ),
    ".github/workflows/ci.yml": fileArb(lanesArb),
  })
  .map((record) => {
    const tree: Tree = {};
    for (const [path, content] of Object.entries(record)) {
      if (content !== undefined) tree[path] = content;
    }
    return tree;
  });

/** Materializes a tree in a fresh tmp dir, runs `fn` on it, always cleans up. */
function withTree<T>(tree: Tree, fn: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), "toolchain-parity-prop-"));
  try {
    for (const [rel, content] of Object.entries(tree)) {
      const path = join(root, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("the TypeScript toolchain grader and its emitted .mjs twin, fuzzed", () => {
  it("produce identical grades for generated project trees", () => {
    fc.assert(
      fc.property(treeArb, (tree) => {
        withTree(tree, (root) => {
          expect(plain(emitted.gradeToolchain(root))).toEqual(
            plain(gradeToolchain(root)),
          );
        });
      }),
      { numRuns: 100 },
    );
  });

  it("the generator is not vacuous: it fires a rule on every input surface", () => {
    const reached = new Set(
      fc
        .sample(treeArb, { numRuns: 100, seed: 1 })
        .flatMap((tree) =>
          withTree(tree, (root) => gradeToolchain(root).findings).map(
            (f) => f.ruleId,
          ),
        ),
    );
    const bySurface: Record<string, string> = {
      "verify-steps.mjs (gate steps)": "gate-wiring",
      "lefthook.yml / workflows (lanes)": "gate-lane-parity",
      "tsconfig extends chain": "tsconfig-extends-resolves",
      "eslint.config.js": "eslint-covers-emitted-code",
      "vitest.config.ts": "coverage-gate",
    };
    const missing = Object.entries(bySurface)
      .filter(([, id]) => !reached.has(id))
      .map(([surface]) => surface);
    expect(missing).toEqual([]);
  });
});
