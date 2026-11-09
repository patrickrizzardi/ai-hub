#!/bin/bash
# Debian 13's own packages for the four tools: version, and what an install pulls on the hub image
# (simulated, --no-install-recommends), with and without the Chromium layer.
for img in ai-hub:latest ai-hub-spike-media:chrome; do
  echo "################ $img"
  docker run --rm -u 0 "$img" bash -c '
    apt-get update -qq >/dev/null 2>&1
    for p in blender inkscape imagemagick ffmpeg; do
      echo "== $p: $(apt-cache policy $p | sed -n "2p;3p" | tr -s " " | tr "\n" " ")"
      apt-get install -s --no-install-recommends $p 2>/dev/null | awk "/^Inst /{n++} /^Need to get/{g=\$0} /After this operation/{a=\$0} END{print n\" packages; \"g\"; \"a}"
    done
    echo "== imagemagick-7.q16 / libmagickcore: $(apt-cache policy imagemagick-7.q16 | sed -n 3p)"
    echo "== imagemagick policy.xml in Debian: $(apt-cache show imagemagick-7-common 2>/dev/null | grep -m1 ^Version)"
  '
done
