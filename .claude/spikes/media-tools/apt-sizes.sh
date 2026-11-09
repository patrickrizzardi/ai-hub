#!/bin/bash
# Sum of Installed-Size (MB) of the packages an apt install would add, on the hub image with the Chromium layer.
docker run --rm -u 0 ai-hub-spike-media:chrome bash -c '
  apt-get update -qq >/dev/null 2>&1
  for p in blender inkscape imagemagick ffmpeg; do
    pk=$(apt-get install -s --no-install-recommends $p 2>/dev/null | awk "/^Inst /{print \$2}")
    echo "$p: $(echo "$pk" | wc -w) packages, $(apt-cache --no-all-versions show $pk 2>/dev/null | awk "/^Installed-Size:/{s+=\$2} END{printf \"%d\", s/1024}") MB installed"
  done
'
