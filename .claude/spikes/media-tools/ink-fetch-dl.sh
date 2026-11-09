#!/bin/bash
# Inkscape 1.4.4: the AppImage's download page, the redirect target, size, and what checksum is published.
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
for i in $(seq 1 30); do
  code=$(curl -sL -m 30 -o "$M/meta/ink-appimage-dl.html" -w '%{http_code}' https://inkscape.org/release/inkscape-1.4.4/gnulinux/appimage/dl/)
  echo "dl page try $i: $code"
  [ "$code" = 200 ] && break
  sleep 5
done
grep -oiE 'href="[^"]*(AppImage|sha256|\.asc|\.sig|media\.inkscape)[^"]*"' "$M/meta/ink-appimage-dl.html" | sort -u
sed 's/<[^>]*>/ /g' "$M/meta/ink-appimage-dl.html" | tr -s ' \n' | grep -iE 'sha|checksum|signature|md5|size|MiB|MB' | head
