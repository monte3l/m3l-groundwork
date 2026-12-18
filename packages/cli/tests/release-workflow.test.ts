// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Structural checks on `.github/workflows/release.yml`, by text: the repo has
 * no YAML parser dependency (the CLI ships none and parses no YAML), and the
 * workflow's layout (two-space jobs, six-space `- ` steps) is fixed by
 * Prettier, so a line scan is enough.
 */
const workflowPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  ".github",
  "workflows",
  "release.yml",
);

/** The file with whole-line comments dropped, so prose cannot satisfy a check. */
const lines = readFileSync(workflowPath, "utf8")
  .split("\n")
  .filter((line) => !/^\s*#/.test(line));
const text = lines.join("\n");

interface Step {
  text: string;
  run: string;
  /** Raw `env:` lines of the step, e.g. `VERSION: ${{ ... }}`. */
  env: string[];
  condition: string | undefined;
}

interface JobBlock {
  /** Everything above the job's `steps:` key. */
  header: string;
  steps: Step[];
}

function jobBlock(name: string): JobBlock {
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start === -1) throw new Error(`job ${name} is missing`);
  let end = lines.findIndex(
    (l, i) => i > start && /^ {2}[A-Za-z][\w-]*:/.test(l),
  );
  if (end === -1) end = lines.length;
  const body = lines.slice(start, end);
  const stepsAt = body.findIndex((l) => l === "    steps:");
  const headerLines = stepsAt === -1 ? body : body.slice(0, stepsAt);
  const stepLines = stepsAt === -1 ? [] : body.slice(stepsAt + 1);
  const groups: string[][] = [];
  for (const line of stepLines) {
    if (line.startsWith("      - ")) groups.push([line]);
    else groups.at(-1)?.push(line);
  }
  return {
    header: headerLines.join("\n"),
    steps: groups.map((g) => {
      const stepText = g.join("\n");
      const envAt = g.findIndex((l) => /^ {8}env:$/.test(l));
      const env: string[] = [];
      if (envAt !== -1) {
        for (const l of g.slice(envAt + 1)) {
          if (!/^ {10}\S/.test(l)) break;
          env.push(l.trim());
        }
      }
      const runAt = g.findIndex((l) => /^( {8}|\s{6}- )run:/.test(l));
      const run = runAt === -1 ? "" : g.slice(runAt).join("\n");
      return {
        text: stepText,
        run,
        env,
        condition: /^ {8}if: (.*)$/m.exec(stepText)?.[1],
      };
    }),
  };
}

/**
 * A same-repository reusable workflow runs from the caller's commit and cannot
 * carry a ref, so exactly `./.github/workflows/<name>.yml` is allowed: no
 * `..`, no other path, and not GitHub's `$/` form (the pinned actionlint 1.7.7
 * rejects it; the job carries a zizmor suppression instead).
 */
function isLocalWorkflow(uses: string): boolean {
  return (
    /^\.\/\.github\/workflows\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.yml$/.test(uses) &&
    !uses.includes("..")
  );
}

/** The job's `needs:` entries, inline-list or single-value form. */
function needsOf(job: JobBlock): string[] {
  const m = /^ {4}needs:\s*(.*)$/m.exec(job.header);
  if (m === null) return [];
  return (m[1] ?? "")
    .replace(/[[\]]/g, "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** The job's job-level `permissions:` entries (the six-space lines). */
function permissionsOf(job: JobBlock): string[] {
  const hdr = job.header.split("\n");
  const at = hdr.findIndex((l) => l === "    permissions:");
  if (at === -1) return [];
  const out: string[] = [];
  for (const l of hdr.slice(at + 1)) {
    if (!/^ {6}\S/.test(l)) break;
    out.push(l.replace(/\s+#.*$/, "").trim());
  }
  return out;
}

const publish = jobBlock("publish");
const isStage = (s: Step): boolean =>
  /node\s+bin\/npm-stage-publish\.mjs/.test(s.run);

function stageStep(): Step {
  const found = publish.steps.find(isStage);
  if (found === undefined) throw new Error("no staging step in publish");
  return found;
}

describe("release.yml", () => {
  describe("publish job gate", () => {
    it("runs only when a release was created", () => {
      expect(publish.header).toMatch(
        /^ {4}if: needs\.prepare\.outputs\.releases_created == 'true'$/m,
      );
    });
  });

  describe("the staging step", () => {
    it("passes --expect built from an env VERSION sourced from the prepare job", () => {
      const stage = stageStep();
      expect(stage.env).toContain(
        "VERSION: ${{ needs.prepare.outputs.version }}",
      );
      expect(stage.run).toMatch(/--expect[^\n]*\$\{?VERSION\b/);
    });

    it("names the package in --expect, not just the version", () => {
      expect(stageStep().run).toMatch(/--expect[^\n]*@monte3l\/groundwork@/);
    });

    it("keeps `${{ }}` expressions out of the shell body", () => {
      expect(stageStep().run).not.toContain("${{");
    });

    it("publishes to latest as public", () => {
      expect(stageStep().run).toMatch(/--tag latest\b/);
      expect(stageStep().run).toMatch(/--access public\b/);
    });
  });

  describe("step order in publish", () => {
    const steps = publish.steps;
    const stageIndex = steps.findIndex(isStage);
    const indexOf = (pred: (s: Step) => boolean): number =>
      steps.findIndex(pred);

    it.each([
      [
        "the provenance attestation",
        (s: Step) => /actions\/attest-build-provenance@/.test(s.text),
      ],
      [
        "the SBOM attestation",
        (s: Step) => /uses: actions\/attest@/.test(s.text),
      ],
      [
        "the asset upload to the draft",
        (s: Step) => /gh release upload/.test(s.run),
      ],
      ["the release-tag check", (s: Step) => /git ls-remote/.test(s.run)],
    ])("stages after %s", (_label, pred) => {
      const at = indexOf(pred);
      expect(at, "step is missing").toBeGreaterThanOrEqual(0);
      expect(stageIndex).toBeGreaterThan(at);
    });

    it("makes staging the last mutating step: only an always() step may follow", () => {
      expect(stageIndex).toBeGreaterThanOrEqual(0);
      for (const later of steps.slice(stageIndex + 1)) {
        expect(later.condition).toMatch(/always\(\)/);
      }
    });
  });

  describe("the staged-ids step", () => {
    const show = publish.steps.find((s) => /Show the staged ids/.test(s.text));
    const elseBranch = (): string => {
      const run = show?.run ?? "";
      const at = run.search(/^\s*else\s*$/m);
      expect(at, "no else branch").toBeGreaterThanOrEqual(0);
      return run.slice(at);
    };

    it("does not claim nothing was staged when no id was recorded", () => {
      expect(elseBranch()).not.toMatch(/no staged version/i);
    });

    it("points at `npm stage list` and emits a ::warning annotation", () => {
      expect(elseBranch()).toMatch(/npm stage list/i);
      expect(elseBranch()).toMatch(/::warning/);
    });
  });

  describe("supply chain", () => {
    it("pins every action and reusable workflow to a 40-hex commit SHA", () => {
      const uses = [...text.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map(
        (m) => m[1] ?? "",
      );
      expect(uses.length).toBeGreaterThan(0);
      // A same-repository reusable workflow runs from this same commit and
      // cannot carry a ref, so exactly `./.github/workflows/<name>.yml` is exempt.
      const isPinned = (u: string): boolean => /^[^@\s]+@[0-9a-f]{40}$/.test(u);
      expect(uses.filter((u) => !isPinned(u) && !isLocalWorkflow(u))).toEqual(
        [],
      );
    });

    it.each([
      ["a path outside workflows", "./scripts/x.yml", false],
      ["a traversal", "./.github/workflows/../x.yml", false],
      [
        "a same-repository workflow with a ref",
        "./.github/workflows/soak.yml@main",
        false,
      ],
      ["a non-yml file", "./.github/workflows/soak.sh", false],
      ["a nested path", "./.github/workflows/a/b.yml", false],
      [
        "the $/ form (actionlint 1.7.7 rejects it)",
        "$/.github/workflows/soak.yml",
        false,
      ],
      ["a same-repository workflow", "./.github/workflows/soak.yml", true],
    ])("local-workflow allowance: %s", (_label, value, allowed) => {
      expect(isLocalWorkflow(value)).toBe(allowed);
    });

    it("resets top-level permissions instead of granting write-all", () => {
      const top = lines.filter((l) => /^permissions:/.test(l));
      expect(top).toEqual(["permissions: {}"]);
      expect(text).not.toMatch(/write-all/);
    });
  });

  // A run can wait for an approval or pick up an older release, so
  // github.sha is not always the released commit: package what release-please
  // reports, and tell the shared finalize workflow which commit was built.
  describe("the released commit", () => {
    const releasedSha =
      "${{ fromJSON(needs.prepare.outputs.outputs_json).sha }}";

    // Checking out `ref: <released sha>` directly runs unproved code, so the
    // run's commit is checked out with full history, the released commit is
    // proved to be in the live history of the branch (fetched in the step: not
    // HEAD, which a delayed run may trail, and not refs/remotes/origin/<branch>,
    // which checkout rewinds to the run's commit), and only then switched to.
    it.each(["pack", "publish"])(
      "%s proves the released commit is an ancestor, then switches to it",
      (name) => {
        const { steps } = jobBlock(name);
        const at = steps.findIndex((s) =>
          /uses: actions\/checkout@/.test(s.text),
        );
        expect(at, "no checkout step").toBeGreaterThanOrEqual(0);
        const checkoutLines = steps[at]?.text.split("\n") ?? [];
        expect(checkoutLines).toContain("          fetch-depth: 0");
        expect(checkoutLines.some((l) => /^\s*ref:/.test(l))).toBe(false);

        const switcher = steps[at + 1];
        expect(switcher?.env).toContain(`RELEASED_SHA: ${releasedSha}`);
        const run = switcher?.run ?? "";
        expect(run).not.toContain("${{");
        expect(run).toContain("^[0-9a-f]{40}$");
      },
    );

    // The switch step's script, dedented from its `run: |` block.
    const switchBody = (job: string): string => {
      const step = jobBlock(job).steps.find((s) =>
        /name: Switch to the released commit/.test(s.text),
      );
      expect(step, `no switch step in ${job}`).toBeDefined();
      return (step?.run ?? "")
        .split("\n")
        .slice(1)
        .map((l) => l.replace(/^ {10}/, ""))
        .join("\n");
    };

    it("runs the same switch script in pack and publish", () => {
      expect(switchBody("pack")).not.toBe("");
      expect(switchBody("publish")).toBe(switchBody("pack"));
    });

    describe.skipIf(process.platform === "win32")("the switch script", () => {
      let dir: string | undefined;
      afterEach(() => {
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
        dir = undefined;
      });

      const git = (cwd: string, ...args: string[]): string => {
        const r = spawnSync(
          "git",
          [
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            ...args,
          ],
          { cwd, encoding: "utf8" },
        );
        if (r.status !== 0) {
          throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
        }
        return r.stdout.trim();
      };

      const head = (cwd: string): string => git(cwd, "rev-parse", "HEAD");

      /**
       * A bare `origin` holds main = first -> second -> newer and
       * side = first -> third. The work repo is left as actions/checkout leaves
       * it when main has moved on: HEAD detached at `second` (the run's own,
       * older commit) and `refs/remotes/origin/main` rewound to `second`, so
       * only a fetch in the script can see `newer`.
       */
      const setup = (): {
        cwd: string;
        origin: string;
        first: string;
        second: string;
        newer: string;
        side: string;
      } => {
        const cwd = mkdtempSync(join(tmpdir(), "release-switch-"));
        dir = cwd;
        git(cwd, "init", "-q", "-b", "main");
        git(cwd, "commit", "-q", "--allow-empty", "-m", "first");
        const first = git(cwd, "rev-parse", "HEAD");
        git(cwd, "commit", "-q", "--allow-empty", "-m", "second");
        const second = git(cwd, "rev-parse", "HEAD");
        git(cwd, "commit", "-q", "--allow-empty", "-m", "newer");
        const newer = git(cwd, "rev-parse", "HEAD");
        git(cwd, "checkout", "-q", "-b", "side", first);
        git(cwd, "commit", "-q", "--allow-empty", "-m", "third");
        const side = git(cwd, "rev-parse", "HEAD");
        const origin = join(cwd, "origin.git");
        git(cwd, "init", "-q", "--bare", origin);
        git(cwd, "remote", "add", "origin", origin);
        git(cwd, "push", "-q", "origin", "main", "side");
        git(cwd, "checkout", "-q", "--detach", second);
        git(cwd, "branch", "-q", "-D", "main", "side");
        git(cwd, "update-ref", "refs/remotes/origin/main", second);
        return { cwd, origin, first, second, newer, side };
      };

      const run = (
        cwd: string,
        released: string,
      ): { status: number | null; head: string } => {
        const r = spawnSync("bash", ["-e", "-c", switchBody("pack")], {
          cwd,
          encoding: "utf8",
          env: {
            PATH: process.env["PATH"] ?? "",
            RELEASED_SHA: released,
            GITHUB_REF_NAME: "main",
          },
        });
        return { status: r.status, head: head(cwd) };
      };

      it("switches to an older release picked up by a later run", () => {
        const { cwd, first } = setup();
        expect(run(cwd, first)).toEqual({ status: 0, head: first });
      });

      it("accepts HEAD itself", () => {
        const { cwd, second } = setup();
        expect(run(cwd, second)).toEqual({ status: 0, head: second });
      });

      // A delayed run started from an older push can pick up a release PR that
      // merged after it: the released commit is newer than HEAD and than the
      // rewound refs/remotes/origin/main, yet at the live tip of origin's main.
      it("switches to a newer merge picked up by a delayed run", () => {
        const { cwd, second, newer } = setup();
        for (const ref of ["HEAD", "refs/remotes/origin/main"]) {
          const r = spawnSync(
            "git",
            ["merge-base", "--is-ancestor", newer, ref],
            { cwd },
          );
          expect(r.status, `newer is an ancestor of ${ref}`).toBe(1);
        }
        expect(head(cwd)).toBe(second);
        expect(run(cwd, newer)).toEqual({ status: 0, head: newer });
      });

      it.each([
        ["a commit on a side branch", (r: { side: string }) => r.side],
        ["an empty value", () => ""],
        ["a ref name", () => "main"],
      ])("refuses %s and leaves HEAD alone", (_label, pick) => {
        const repo = setup();
        expect(run(repo.cwd, pick(repo))).toEqual({
          status: 1,
          head: repo.second,
        });
      });

      it("fails when the fetch fails and leaves HEAD alone", () => {
        const { cwd, origin, first, second } = setup();
        git(cwd, "remote", "set-url", "origin", join(origin, "missing"));
        const result = run(cwd, first);
        expect(result.status).not.toBe(0);
        expect(result.head).toBe(second);
      });
    });

    it("hands the released commit to the tag check as BUILT_SHA", () => {
      const tagCheck = publish.steps.find((s) => /git ls-remote/.test(s.run));
      expect(tagCheck, "no tag check").toBeDefined();
      expect(tagCheck?.env).toContain(`BUILT_SHA: ${releasedSha}`);
    });

    it("passes the released commit to finalize as built-sha", () => {
      expect(jobBlock("finalize").header.split("\n")).toContain(
        `      built-sha: ${releasedSha}`,
      );
    });

    it("never references github.sha", () => {
      expect(text).not.toMatch(/github\.sha|GITHUB_SHA/);
    });

    it("pins the prepare and publish shared workflows to one and the same SHA", () => {
      // A finalize pin older than the built-sha input fails the run at startup.
      const pins = [
        ...text.matchAll(
          /release-(prepare|publish)\.yml@([0-9a-f]{40})(?![0-9a-f])/g,
        ),
      ];
      expect(pins.map((m) => m[1])).toEqual(["prepare", "publish"]);
      expect(pins[0]?.[2]).toBe(pins[1]?.[2]);
    });
  });

  describe("replay and soak gates", () => {
    it("makes publish need prepare, pack, replay and soak", () => {
      expect(needsOf(publish)).toEqual(
        expect.arrayContaining(["prepare", "pack", "replay", "soak"]),
      );
    });

    it("leaves publish on the default success() check", () => {
      const condition = /^ {4}if: (.*)$/m.exec(publish.header)?.[1] ?? "";
      expect(condition).not.toBe("");
      expect(condition).not.toMatch(/\b(always|failure|cancelled)\(\)/);
    });

    it.each(["replay", "soak"])("%s needs pack", (name) => {
      expect(needsOf(jobBlock(name))).toContain("pack");
    });

    it.each(["replay", "soak"])("%s holds only contents: read", (name) => {
      expect(permissionsOf(jobBlock(name))).toEqual(["contents: read"]);
    });

    it("soak calls the local reusable workflow", () => {
      const uses = /^ {4}uses: (\S+)/m.exec(jobBlock("soak").header)?.[1];
      expect(uses).toBeDefined();
      expect(isLocalWorkflow(uses ?? "")).toBe(true);
    });

    it("soak's uses line keeps the zizmor self-repository suppression", () => {
      const line = /^ {4}uses: .*$/m.exec(jobBlock("soak").header)?.[0];
      expect(line).toContain("# zizmor: ignore[self-repository]");
    });

    it("replay runs bin/replay.mjs on the release-assets tarball", () => {
      const { steps } = jobBlock("replay");
      const download = steps.findIndex(
        (s) =>
          /uses: actions\/download-artifact@/.test(s.text) &&
          /name: release-assets/.test(s.text),
      );
      const replay = steps.findIndex((s) =>
        /node\s+bin\/replay\.mjs/.test(s.run),
      );
      expect(download, "no release-assets download").toBeGreaterThanOrEqual(0);
      expect(replay, "no replay step").toBeGreaterThan(download);
      expect(steps[replay]?.run).toMatch(
        /--candidate[^\n]*release-assets\/[^\n]*\.tgz/,
      );
    });

    it("never invokes verify.mjs anywhere in the workflow", () => {
      expect(text).not.toMatch(/verify\.mjs/);
    });
  });

  describe("the pack digests", () => {
    const pack = jobBlock("pack");
    const digestStep = pack.steps.find((s) => /^ {8}id: digest$/m.test(s.text));

    it("exposes both digests as outputs of the `digest` step", () => {
      expect(digestStep, "no step with id digest").toBeDefined();
      expect(pack.header).toContain(
        "tarball_sha256: ${{ steps.digest.outputs.tarball_sha256 }}",
      );
      expect(pack.header).toContain(
        "sbom_sha256: ${{ steps.digest.outputs.sbom_sha256 }}",
      );
    });

    it("writes both digest outputs from the digest step", () => {
      expect(digestStep?.run).toMatch(
        /tarball_sha256=[^\n]*>> "\$GITHUB_OUTPUT"/,
      );
      expect(digestStep?.run).toMatch(/sbom_sha256=[^\n]*>> "\$GITHUB_OUTPUT"/);
    });

    it("records the digests before the artifact is uploaded", () => {
      const at = pack.steps.findIndex((s) => /^ {8}id: digest$/m.test(s.text));
      const upload = pack.steps.findIndex((s) =>
        /uses: actions\/upload-artifact@/.test(s.text),
      );
      expect(at).toBeGreaterThanOrEqual(0);
      expect(upload).toBeGreaterThan(at);
    });
  });

  describe("the digest check in publish", () => {
    const steps = publish.steps;
    const check = steps.findIndex((s) =>
      /needs\.pack\.outputs\.tarball_sha256/.test(s.text),
    );
    const download = steps.findIndex(
      (s) =>
        /uses: actions\/download-artifact@/.test(s.text) &&
        /name: release-assets/.test(s.text),
    );
    const firstAttest = steps.findIndex((s) =>
      /uses: actions\/attest(-build-provenance)?@/.test(s.text),
    );
    const tagCheck = steps.findIndex((s) => /git ls-remote/.test(s.run));

    it("exists and runs after the release-assets download", () => {
      expect(check, "no digest-check step").toBeGreaterThanOrEqual(0);
      expect(download, "no download step").toBeGreaterThanOrEqual(0);
      expect(check).toBeGreaterThan(download);
    });

    it("runs before the first attestation and the tag check", () => {
      expect(firstAttest, "no attest step").toBeGreaterThanOrEqual(0);
      expect(tagCheck, "no tag check").toBeGreaterThanOrEqual(0);
      expect(check).toBeLessThan(firstAttest);
      expect(check).toBeLessThan(tagCheck);
    });

    it("takes both digests from needs.pack.outputs through env", () => {
      const step = steps[check];
      expect(step?.env).toContain(
        "TARBALL_SHA256: ${{ needs.pack.outputs.tarball_sha256 }}",
      );
      expect(step?.env).toContain(
        "SBOM_SHA256: ${{ needs.pack.outputs.sbom_sha256 }}",
      );
    });

    it("keeps `${{ }}` out of the shell body and fails on a mismatch", () => {
      const run = steps[check]?.run ?? "";
      expect(run).not.toContain("${{");
      expect(run).toMatch(/sha256sum/);
      expect(run).toMatch(/exit 1/);
    });
  });

  describe("record-history job", () => {
    // Resolved lazily so a missing job fails these tests, not the whole file.
    const job = (): JobBlock => jobBlock("record-history");
    const isGenerator = (s: Step): boolean =>
      /node\s+bin\/build-template-history\.mjs/.test(s.run);
    const isCheckout = (s: Step): boolean =>
      /uses: actions\/checkout@/.test(s.text);
    const isAppToken = (s: Step): boolean =>
      /uses: actions\/create-github-app-token@/.test(s.text);
    const allRun = (): string =>
      job()
        .steps.map((s) => s.run)
        .join("\n");

    it("is gated on a created release and on prepare and finalize", () => {
      const { header } = job();
      expect(header).toMatch(/^ {4}needs: \[\s*prepare,\s*finalize\s*\]$/m);
      expect(header).toMatch(
        /^ {4}if: needs\.prepare\.outputs\.releases_created == 'true'$/m,
      );
    });

    it("grants the job exactly contents: read", () => {
      const { header } = job();
      const at = header.split("\n").findIndex((l) => l === "    permissions:");
      expect(at, "no job-level permissions").toBeGreaterThanOrEqual(0);
      const granted = header
        .split("\n")
        .slice(at + 1)
        .filter((l) => /^ {6}\S/.test(l) || /^\s*$/.test(l))
        .map((l) => l.trim())
        .filter((l) => l !== "");
      expect(granted).toEqual(["contents: read"]);
    });

    it("checks out with no persisted credentials, full history and tags", () => {
      const checkout = job().steps.find(isCheckout);
      expect(checkout, "no checkout step").toBeDefined();
      expect(checkout?.text).toMatch(/persist-credentials: false/);
      expect(checkout?.text).toMatch(/fetch-depth: 0\b/);
      expect(checkout?.text).toMatch(/fetch-tags: true/);
    });

    it("runs the generator and installs no dependencies", () => {
      const { steps } = job();
      expect(steps.some(isGenerator), "no generator step").toBe(true);
      expect(steps.some((s) => /pnpm\s+install/.test(s.run))).toBe(false);
    });

    it("mints the App token with the release App secrets", () => {
      const token = job().steps.find(isAppToken);
      expect(token, "no app-token step").toBeDefined();
      expect(token?.text).toMatch(
        /client-id: \$\{\{ secrets\.RELEASE_APP_CLIENT_ID \}\}/,
      );
      expect(token?.text).toMatch(
        /private-key: \$\{\{ secrets\.RELEASE_APP_PRIVATE_KEY \}\}/,
      );
    });

    it("orders checkout, generator, then the App token, before any write", () => {
      const { steps } = job();
      const checkout = steps.findIndex(isCheckout);
      const generate = steps.findIndex(isGenerator);
      const token = steps.findIndex(isAppToken);
      expect(checkout, "no checkout").toBeGreaterThanOrEqual(0);
      expect(generate, "no generator").toBeGreaterThan(checkout);
      expect(token, "no app token").toBeGreaterThan(generate);
      const firstWrite = steps.findIndex((s) =>
        /gh api|gh pr create|git commit|git push/.test(s.run),
      );
      expect(firstWrite, "no writing step").toBeGreaterThan(token);
    });

    it("skips when the generated file has no diff", () => {
      expect(allRun()).toMatch(/git diff --quiet|git status --porcelain/);
    });

    it("tolerates an already-existing branch or pull request", () => {
      const run = allRun();
      expect(run).toMatch(
        /gh pr (list|view)|pulls\?head=|already exists|\|\| true/,
      );
    });

    it("commits through the contents API so GitHub signs it, never git push", () => {
      const run = allRun();
      expect(run).toMatch(/gh api[^\n]*contents\//);
      expect(run).not.toMatch(/git push/);
    });

    it("sends the ~525 KB body on stdin, not as a -f content= argument", () => {
      const run = allRun();
      expect(run).toMatch(/--input -/);
      expect(run).not.toMatch(/content=/);
    });

    it("words the commit `chore: record ... template history` with a sign-off", () => {
      const run = allRun();
      expect(run).toMatch(/chore: record [^\n]*template history/);
      expect(run).toMatch(/Signed-off-by:/);
    });

    it("opens the PR against the default branch, titled from an env VERSION", () => {
      const opener = job().steps.find((s) =>
        /gh pr create|gh api[^\n]*\/pulls\b/.test(s.run),
      );
      expect(opener, "no PR-opening step").toBeDefined();
      expect(opener?.env).toContain(
        "VERSION: ${{ needs.prepare.outputs.version }}",
      );
      expect(opener?.run).toMatch(
        /chore: record [^\n]*\$\{?VERSION\b[^\n]*template history/,
      );
      expect(opener?.run).toMatch(/\bmain\b/);
    });

    it("keeps `${{ }}` expressions out of every shell body", () => {
      const { steps } = job();
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        expect(step.run).not.toContain("${{");
      }
    });
  });
});
