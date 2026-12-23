#!/bin/sh
# SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
# SPDX-License-Identifier: MIT

# A genuinely fresh bootstrap: this repo's own built CLI emitting the baseline
# into the (empty) workspace, exactly as a user would have just run it. The
# CLI copies no /customize skill, so the only one in play is the plugin under test.
set -eu
CLI="$(cd "$(dirname "$0")/../../../cli" && pwd)/bin/m3l-groundwork.mjs"
node "$CLI" . --name eval-fresh-project --skip-install >/dev/null
