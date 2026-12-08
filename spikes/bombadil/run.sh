#!/usr/bin/env bash
# usage: run.sh <time-limit> <width> <height> <trace-out> [start-path] [extra bombadil args...]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
scratch=/tmp/bomb-run
export CHROME="${CHROME:-$(ls /toolchains/playwright/*/browsers/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell | head -1)}"
limit="$1"; width="$2"; height="$3"; trace="$4"; startPath="${5:-/board}"; shift 5 || shift $#
"$scratch/bin/bombadil" browser test --chrome-variant headless-shell --no-sandbox --headless \
  --width "$width" --height "$height" --cookie "hub_session=$(cat "$scratch/session")" \
  --time-limit "$limit" --output-path "$trace" --output-path-overwrite "$@" \
  "http://127.0.0.1:5173$startPath" "$here/spec.ts"
