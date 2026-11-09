#!/bin/bash
# Fetch inkscape.org's release page and its Linux download page for 1.4.4 (retrying: the site is flaky).
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media/meta
get() { # url out
  for i in $(seq 1 30); do
    code=$(curl -sL -m 25 -o "$2" -w '%{http_code}' "$1")
    echo "$1 try $i: $code"
    [ "$code" = 200 ] && return 0
    sleep 5
  done
  return 1
}
get https://inkscape.org/release/inkscape-1.4.4/ "$M/ink-144.html"
get https://inkscape.org/release/inkscape-1.4.4/gnulinux/ "$M/ink-144-linux.html"
