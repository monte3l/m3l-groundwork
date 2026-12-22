// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * A marketplace install loads `packages/plugin` as-is, so
 * `skills/customize/` must hold every file the skill text tells Claude to read
 * "alongside this file". The four map modules live in `src/` and are copied
 * into the skill directory by `bin/sync-plugin-skill.mjs`. The payload list is
 * a hand-pinned mirror of `CUSTOMIZE_SKILL_FILE_NAMES` in
 * `packages/cli/src/customize-paths.ts` (not imported: the plugin tsconfig
 * rootDir is this package), so a plugin install holds what a CLI install holds.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, "..");
const srcDir = join(pluginDir, "src");
const skillDir = join(pluginDir, "skills", "customize");

const MODULES = [
  "kind-facet-map.ts",
  "domain-map.ts",
  "pack-map.ts",
  "plugin-map.ts",
];
const PAYLOAD = [
  "SKILL.md",
  ...MODULES,
  "step-0-reconcile.md",
  "step-3-round-1.md",
  "pack-install.md",
  "add-pack.md",
  "update.md",
];
const SYNC_HINT = "run `node bin/sync-plugin-skill.mjs` to refresh the copies";

const skillFiles = readdirSync(skillDir);
const srcModules = new Set(
  readdirSync(srcDir).filter((f) => f.endsWith(".ts") && f !== "index.ts"),
);

/** File names the skill's Markdown tells Claude to read from its own directory. */
function referencedNames(): Set<string> {
  const found = new Set<string>();
  for (const file of skillFiles.filter((f) => f.endsWith(".md"))) {
    const text = readFileSync(join(skillDir, file), "utf8");
    for (const m of text.matchAll(/`([^`/\s]+\.ts)`/g)) {
      if (srcModules.has(m[1] as string)) found.add(m[1] as string);
    }
    for (const m of text.matchAll(/\]\(([^)/\s#]+\.md)\)/g)) {
      found.add(m[1] as string);
    }
  }
  return found;
}

describe("plugin customize skill directory is self-contained", () => {
  it("holds exactly the CLI install payload", () => {
    expect([...skillFiles].sort()).toEqual([...PAYLOAD].sort());
  });

  it("the scan of referenced files finds all four map modules", () => {
    expect([...referencedNames()]).toEqual(expect.arrayContaining(MODULES));
  });

  it.each([...referencedNames()])(
    "referenced file %s exists in the skill directory",
    (name) => {
      expect(existsSync(join(skillDir, name)), `${name} is missing`).toBe(true);
    },
  );

  it.each(MODULES)("%s is byte-identical to its src copy", (name) => {
    const copy = join(skillDir, name);
    expect(existsSync(copy), `${copy} is missing: ${SYNC_HINT}`).toBe(true);
    expect(
      readFileSync(copy, "utf8") === readFileSync(join(srcDir, name), "utf8"),
      `${name} differs from src/${name}: ${SYNC_HINT}`,
    ).toBe(true);
  });

  it.each(MODULES)("%s imports only siblings in the skill dir", (name) => {
    const copy = join(skillDir, name);
    expect(existsSync(copy), `${copy} is missing: ${SYNC_HINT}`).toBe(true);
    const text = readFileSync(copy, "utf8");
    const specs = [...text.matchAll(/from\s+"(\.[^"]+)"/g)].map(
      (m) => m[1] as string,
    );
    for (const spec of specs) {
      expect(spec).toMatch(/^\.\/[^/]+\.js$/);
      const sibling = spec.replace(/^\.\//, "").replace(/\.js$/, ".ts");
      expect(
        existsSync(join(skillDir, sibling)),
        `${name} imports ${spec} but ${sibling} is not in the skill dir`,
      ).toBe(true);
    }
  });
});
