#!/bin/bash
# ldd over each tool's main binaries inside a given image, tools mounted read-only at /toolchains.
# usage: ldd-all.sh <image>
IMG="$1"
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
docker run --rm -v "$M/tc:/toolchains:ro" "$IMG" bash -c '
  miss() { # binary...: unique missing sonames
    for b in "$@"; do ldd "$b" 2>&1 | grep "not found" ; done | sed "s/^[[:space:]]*//" | sort -u
  }
  echo "== blender"; miss /toolchains/blender/5.2.3/blender
  echo "== blender libs (all .so under lib/ and 5.2/python)"
  find /toolchains/blender/5.2.3 -name "*.so*" -type f | while read f; do ldd "$f" 2>&1 | grep "not found" | sed "s/^[[:space:]]*/$(basename $f): /"; done | sed "s/^[^:]*: //" | sort | uniq -c | sort -rn | head -40
  echo "== ffmpeg gpl"; miss /toolchains/ffmpeg-gpl/9.0.2/bin/*
  echo "== ffmpeg lgpl"; miss /toolchains/ffmpeg-lgpl/9.0.2/bin/*
  echo "== imagemagick"; miss /toolchains/imagemagick-offset/7.1.2-35/usr/bin/magick
  find /toolchains/imagemagick-offset/7.1.2-35/usr/lib -maxdepth 1 -name "*.so*" -type f | while read f; do ldd "$f" 2>&1 | grep "not found"; done | sed "s/^[[:space:]]*//" | sort | uniq -c
  echo "== inkscape"; if [ -d /toolchains/inkscape ]; then miss /toolchains/inkscape/*/usr/bin/inkscape; fi
'
