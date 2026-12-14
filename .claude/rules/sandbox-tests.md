# Tests under the sandbox

Claude Code runs commands in the organization's sandbox, so a test that works in a plain shell
can fail there. Three rules keep them working:

- A test fixture that makes a git commit passes `-c commit.gpgsign=false`. The sandbox cannot
  reach `~/.gnupg`, so a global `commit.gpgsign` fails the commit.
- A script or test makes temporary files with a template under `$TMPDIR`
  (`mktemp -d "${TMPDIR:-/tmp}/name.XXXXXX"`). On macOS a `mktemp` with no template writes under
  `/var/folders`, which the sandbox refuses.
- Node's built-in `fetch` ignores the proxy and fails with `ENOTFOUND` on macOS or `EAI_AGAIN` on Linux.
  Set `NODE_USE_ENV_PROXY=1` on the one command that needs the network, never globally, because a
  test's stub server on `127.0.0.1` would then go through the proxy. The variable only routes the
  call through the proxy: a host the sandbox does not allow is still refused.

This file is the same in every monte3l repository, and the template sync in `monte3l/.github`
refreshes it from `blueprint/files/sandbox-tests.md`. Change it there. How this repository meets
the rules goes in its own rule files, such as `.claude/rules/tests.md`, never here: an edited
copy is never refreshed again.
