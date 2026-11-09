#!/bin/bash
# ImageMagick AppImage: unpack by running it (--appimage-extract) inside a one-off container on the
# hub's image (no FUSE, user bun), timed. Output lands in $M/tc/imagemagick-run/.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
mkdir -p "$M/tc/imagemagick-run"
chmod 777 "$M/tc/imagemagick-run"
cp "$M/dl/ImageMagick-7.1.2-35-gcc-x86_64.AppImage" "$M/tc/imagemagick-run/im.AppImage"
chmod 755 "$M/tc/imagemagick-run/im.AppImage"
docker run --rm -v "$M/tc/imagemagick-run:/out" -w /out ai-hub:latest sh -c '
  s=$(date +%s%N)
  ./im.AppImage --appimage-extract >/tmp/extract.log 2>&1; echo "exit $?"
  echo "[t] extract $(( ($(date +%s%N)-s)/1000000 ))ms"
  tail -3 /tmp/extract.log
  ls squashfs-root | head -20
  du -sm squashfs-root
  find squashfs-root -type f | wc -l
'
