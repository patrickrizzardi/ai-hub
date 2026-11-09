#!/bin/bash
# Blender in the production sandbox recipe, its folder read-only. IMG picks the image.
D=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
cp "$D/blender-task.sh" "$D/blender-home-task.sh" "$M/out/proj/"
bash "$D/sb.sh" "${IMG:-ai-hub-spike-media:blender-chrome}" --cwd /out/proj --ro /toolchains/blender/5.2.3 \
  --path /toolchains/blender/5.2.3 -- "sh /out/proj/${TASK:-blender-task.sh}" 2>&1
