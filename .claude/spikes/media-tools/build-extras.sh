#!/bin/bash
# Builds each tool's extra-package image twice: on the hub image alone (base) and on the hub image
# plus the Chromium layer (chrome), then prints docker's disk size for each.
cd /home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools || exit 1
build() { # name base pkgs
  docker build -q -f Dockerfile.extra --build-arg "BASE=$2" --build-arg "PKGS=$3" -t "ai-hub-spike-media:$1" . >/dev/null || echo "BUILD FAILED $1"
}
build blender-base ai-hub:latest "libgl1 libice6 libsm6 libx11-6 libxext6 libxfixes3 libxi6 libxrender1 libxkbcommon0 libxt6t64"
build blender-chrome ai-hub-spike-media:chrome "libgl1 libice6 libsm6 libxi6 libxrender1 libxt6t64"
build im-base ai-hub:latest "libfontconfig1 libfreetype6 libfribidi0 libharfbuzz0b libx11-6 fonts-dejavu-core"
build im-chrome ai-hub-spike-media:chrome "libfontconfig1 libfreetype6 libfribidi0 libharfbuzz0b fonts-dejavu-core"
build unpack ai-hub:latest "xz-utils squashfs-tools"
docker images --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep -E '^ai-hub(-spike-media)?:' | sort
for t in blender-base blender-chrome im-base im-chrome unpack; do
  echo "== $t"; docker run --rm "ai-hub-spike-media:$t" cat /usr/share/spike-extra-packages.txt | sort -k2 -n -r
done
