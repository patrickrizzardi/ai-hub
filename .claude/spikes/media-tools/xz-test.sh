#!/bin/bash
# Does the hub image unpack the .tar.xz files? Base image (no xz) vs the image with xz-utils.
# The stream form is what install.ts does today for gzip: decompress, then feed tar's stdin.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
for img in ai-hub:latest ai-hub-spike-media:unpack; do
  echo "=========== $img"
  docker run --rm -v "$M/dl:/dl:ro" "$img" bash -c '
    F="--no-same-owner --no-same-permissions --no-overwrite-dir --delay-directory-restore"
    t() { s=$(date +%s%N); "$@"; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms $1 $2 $3"; }
    which xz || echo "no xz binary"
    mkdir -p /tmp/a /tmp/b /tmp/c
    echo "-- tar -xJf (needs xz)"; t tar -xJf /dl/ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-9.0.tar.xz $F --strip-components=1 -C /tmp/a 2>&1 | tail -2
    echo "-- tar -xf on a .xz (auto-detect)"; t tar -xf /dl/ffmpeg-n9.0.2-48-gd4070a14ce-linux64-lgpl-9.0.tar.xz $F --strip-components=1 -C /tmp/b 2>&1 | tail -2
    if which xz >/dev/null; then
      echo "-- xz -dc | tar -x (the stream form)"; s=$(date +%s%N); xz -dc /dl/blender-5.2.3-linux-x64.tar.xz | tar -x $F --strip-components=1 -C /tmp/c; echo "[t] $(( ($(date +%s%N)-s)/1000000 ))ms blender xz|tar"; du -sm /tmp/c
    fi
    ls /tmp/a | head -3
  '
done
