#!/bin/bash
# Runs ffmpeg-task.sh for the gpl and lgpl builds, each in the sandbox with its folder read-only.
D=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
cp "$D/ffmpeg-task.sh" "$M/out/proj/"
for v in gpl lgpl; do
  echo "=========== $v"
  bash "$D/sb.sh" "${IMG:-ai-hub-spike-media:chrome}" --cwd /out/proj --ro /toolchains/ffmpeg-$v/9.0.2 \
    --path /toolchains/ffmpeg-$v/9.0.2/bin -- "sh /out/proj/ffmpeg-task.sh $v" 2>&1 | grep -v '^Svt'
done
