#!/bin/bash
# ImageMagick in the production sandbox recipe, the unpacked AppImage read-only.
D=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
mkdir -p "$M/tc/imagemagick"
[ -d "$M/tc/imagemagick/7.1.2-35" ] || cp -a "$M/tc/imagemagick-offset/7.1.2-35" "$M/tc/imagemagick/7.1.2-35"
cp "$D/${TASK:-im-task.sh}" "$D/im-policy.xml" "$M/out/proj/"
bash "$D/sb.sh" "${IMG:-ai-hub-spike-media:im-chrome}" --cwd /out/proj --ro /toolchains/imagemagick/7.1.2-35 \
  --path /toolchains/imagemagick/7.1.2-35/usr/bin -- "sh /out/proj/${TASK:-im-task.sh}" 2>&1
