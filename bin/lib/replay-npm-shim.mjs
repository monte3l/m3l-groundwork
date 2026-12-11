// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * A shim `npm` for the replay's G6 re-check (tracker: M3L-283).
 *
 * After the replay applies a staged update, the project's lock records the
 * candidate's own version, so the re-check's `--update --fetch-base` asks
 * npm for that version. On the release pull request it is not published
 * yet, and npm answers `notarget`. With the shim first on PATH, `npm pack
 * <package>@<candidate version> --pack-destination <dir>` is served from the
 * candidate tarball itself, which is also the truest base: it is what was
 * just applied. Every other call goes to the real npm unchanged.
 *
 * It serves the candidate's version even when npm has it. In the merge
 * queue the candidate is packed from the checkout under the last released
 * version, and the published templates of that version are not what was
 * applied, so the candidate's own tarball is the right base there too.
 *
 * Only `fetch-base.ts`'s call shape is supported: `pack <spec>
 * --pack-destination <dir>` always copies the file and prints `--json`
 * output. POSIX only: the shim is a Node script named `npm`, found through
 * PATH, next to a `package.json` that makes it an ES module.
 */
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import process from "node:process";

/** The first executable `npm` on `path` outside `skip`, or `undefined`. */
function findRealNpm(path, skip) {
  for (const entry of (path ?? "").split(delimiter)) {
    if (entry === "" || resolve(entry) === skip) continue;
    const candidate = join(entry, "npm");
    try {
      accessSync(candidate, constants.X_OK);
      return resolve(candidate);
    } catch {
      // Not here, or not executable: the next PATH entry may have it.
    }
  }
  return undefined;
}

/** The file name `npm pack` gives `packageName@version`. */
function packedName(packageName, version) {
  return `${packageName.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

/**
 * The `--pack-destination` of an `npm pack <packageName>@<version>` call, the
 * one call the shim serves; `undefined` for anything else, which goes to the
 * real npm.
 */
function servedDestination(args, { packageName, version }) {
  if (args[0] !== "pack") return undefined;
  let destination;
  const specs = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--pack-destination") destination = args[++i];
    else if (arg.startsWith("--pack-destination="))
      destination = arg.slice("--pack-destination=".length);
    else if (!arg.startsWith("-")) specs.push(arg);
  }
  if (specs.length !== 1 || specs[0] !== `${packageName}@${version}`)
    return undefined;
  return destination === undefined || destination === ""
    ? undefined
    : destination;
}

/**
 * Runs inside the shim and returns its exit code: serves the one request
 * from the candidate tarball, or runs the real npm with the same arguments.
 * @public Exported for the shim `writeNpmShim` writes, which imports this
 * file by URL, so knip cannot see the use.
 */
export function runShim(config, args) {
  const destination = servedDestination(args, config);
  if (destination === undefined) {
    const real = spawnSync(config.realNpm, args, { stdio: "inherit" });
    if (real.error !== undefined) {
      process.stderr.write(`replay npm shim: ${real.error.message}\n`);
      return 1;
    }
    return real.status ?? 1;
  }
  const filename = packedName(config.packageName, config.version);
  copyFileSync(config.tarball, join(destination, filename));
  process.stdout.write(
    JSON.stringify([
      { name: config.packageName, version: config.version, filename },
    ]) + "\n",
  );
  return 0;
}

/**
 * Writes the shim to `dir/npm`. `path` is searched now for the real npm,
 * whose absolute path the shim keeps. Returns the directory to put first on
 * PATH, and `env`, which does so on a copy of an environment.
 */
export function writeNpmShim({
  dir,
  packageName,
  version,
  tarball,
  path = process.env.PATH,
}) {
  const binDir = resolve(dir);
  const realNpm = findRealNpm(path, binDir);
  if (realNpm === undefined)
    throw new Error("no npm found on PATH for the replay's npm shim to run");
  mkdirSync(binDir, { recursive: true });
  // The shim has no extension; this makes Node load it as ESM whatever
  // package.json sits above the work directory.
  writeFileSync(join(binDir, "package.json"), '{ "type": "module" }\n');
  const config = { packageName, version, tarball: resolve(tarball), realNpm };
  const shim = join(binDir, "npm");
  writeFileSync(
    shim,
    [
      "#!/usr/bin/env node",
      `import { runShim } from ${JSON.stringify(import.meta.url)};`,
      `process.exitCode = runShim(${JSON.stringify(config)}, process.argv.slice(2));`,
      "",
    ].join("\n"),
  );
  chmodSync(shim, 0o755);
  return {
    binDir,
    env: (base) => ({
      ...base,
      PATH:
        base.PATH === undefined || base.PATH === ""
          ? binDir
          : `${binDir}${delimiter}${base.PATH}`,
    }),
  };
}
