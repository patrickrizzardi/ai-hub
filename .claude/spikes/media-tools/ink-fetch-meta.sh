#!/bin/bash
# inkscape.org answered 502 or timed out for the first minutes of the spike; retry until the release
# listing arrives, then save it.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media/meta
mkdir -p "$M"
for i in $(seq 1 60); do
  code=$(curl -sL -m 25 -o "$M/ink-release.html" -w '%{http_code}' https://inkscape.org/release/)
  echo "try $i: $code"
  [ "$code" = 200 ] && break
  sleep 8
done
