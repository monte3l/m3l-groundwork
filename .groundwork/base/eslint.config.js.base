// @ts-check
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import { configs } from "typescript-eslint";
import { importX } from "eslint-plugin-import-x";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import tsdoc from "eslint-plugin-tsdoc";
import globals from "globals";

const CJS_DIRNAME = "__dir" + "name";
const CJS_FILENAME = "__file" + "name";

export default defineConfig(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/coverage/**",
      // .claude/agents|skills|rules contain only docs (prompts, reference
      // data a skill reads, not code this project executes); hooks are the
      // only code under .claude/ and stay linted below.
      ".claude/agents/**",
      ".claude/skills/**",
      ".claude/rules/**",
      // A worktree the harness creates (see .prettierignore) is a full,
      // independent checkout under here, with its own eslint-relevant files
      // -- without this, `pnpm lint` from the main checkout also walks (and
      // can fail on) that copy's own in-progress state.
      ".claude/worktrees/**",
    ],
  },
  js.configs.recommended,
  ...configs.recommendedTypeChecked,
  importX.flatConfigs.recommended,
  importX.flatConfigs.typescript,
  {
    files: ["**/*.ts"],
    linterOptions: {
      // Stale eslint-disable directives are always a bug: they either never
      // suppressed anything or the underlying finding was fixed, leaving
      // noise that misleads reviewers.
      reportUnusedDisableDirectives: "error",
    },
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["vitest.config.ts"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      "import-x/resolver-next": [createTypeScriptImportResolver()],
    },
    rules: {
      // --- ESM correctness: the #1 documented gotcha ---------------------
      "import-x/extensions": [
        "error",
        "ignorePackages",
        { js: "always", ts: "never" },
      ],

      // --- Strictness: no `any` in the public API -------------------------
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      // Overlaps `verbatimModuleSyntax` (typescript-eslint warns the two can
      // report the same import twice); kept for the rule's autofix.
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],

      // --- Style / design --------------------------------------------------
      "prefer-const": "error",
      "no-var": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],

      // --- ESM only: ban CommonJS constructs -------------------------------
      "no-restricted-globals": [
        "error",
        { name: CJS_DIRNAME, message: "CommonJS only; this package is ESM." },
        { name: CJS_FILENAME, message: "CommonJS only; this package is ESM." },
        { name: "require", message: "CommonJS only; this package is ESM." },
      ],
      "import-x/no-commonjs": "error",
    },
  },
  {
    files: ["src/**/*.ts"],
    plugins: { tsdoc },
    rules: {
      "tsdoc/syntax": "warn",
      "import-x/no-default-export": "error",
    },
  },
  {
    // CodeQL's js/incomplete-url-substring-sanitization (query help: "Parse a
    // URL before performing a check on its host value") also fires on an
    // assertion such as `expect(url.includes("https://a.example")).toBe(true)`.
    // This catches only that syntactic shape: a string method called with a
    // literal that starts with http(s)://. It cannot follow a URL held in a
    // variable, so CodeQL stays the backstop.
    files: ["**/tests/**/*.ts", "**/*.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name=/^(includes|startsWith|endsWith|indexOf)$/][arguments.0.value=/^https?:\\/\\//]",
          message:
            "A substring check on a URL passes for a look-alike host. Parse it (`new URL(x).hostname`) and compare the host exactly.",
        },
      ],
    },
  },
  {
    files: ["**/*.mjs", "**/*.js"],
    ...configs.disableTypeChecked,
  },
  {
    // tools/ci/ holds the org's verbatim starters (the Vitest summary
    // reporter), which are Node scripts that must not be edited per project.
    files: ["bin/**/*.mjs", ".claude/hooks/**/*.mjs", "tools/ci/**/*.mjs"],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      "import-x/no-unresolved": "off",
    },
  },
);
