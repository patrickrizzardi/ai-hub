#!/bin/bash
# Fonts-only image (what Inkscape and ImageMagick text need on the bare hub image), then exact
# image sizes in bytes (docker image inspect .Size, the same number `docker image ls` rounds).
cd /home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools || exit 1
docker build -q -f Dockerfile.extra --build-arg BASE=ai-hub:latest --build-arg "PKGS=fonts-dejavu-core" -t ai-hub-spike-media:fonts . >/dev/null
docker run --rm ai-hub-spike-media:fonts cat /usr/share/spike-extra-packages.txt
base=$(docker image inspect ai-hub:latest --format '{{.Size}}')
chrome=$(docker image inspect ai-hub-spike-media:chrome --format '{{.Size}}')
echo "image bytes, growth over ai-hub:latest (and over the Chromium layer where the image is built on it)"
for t in chrome blender-base blender-chrome blender-egl im-base im-chrome unpack fonts inkscape-apt; do
  s=$(docker image inspect "ai-hub-spike-media:$t" --format '{{.Size}}')
  echo "$t $s  +$(( (s-base)/1000 )) kB over base  +$(( (s-chrome)/1000 )) kB over chrome-layer"
done
echo "base $base chrome $chrome"
