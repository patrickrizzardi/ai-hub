#!/bin/bash
W=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
docker run --rm -v "$W:/app:ro" -v "$M/tc:/toolchains:ro" -w /app ai-hub:latest bun /app/.claude/spikes/media-tools/check-trees.ts \
  /toolchains/blender/5.2.3 /toolchains/ffmpeg-gpl/9.0.2 /toolchains/ffmpeg-lgpl/9.0.2 \
  /toolchains/imagemagick-offset/7.1.2-35 /toolchains/inkscape/1.4.4
