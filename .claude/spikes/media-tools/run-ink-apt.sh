#!/bin/bash
# Inkscape from Debian's package (ai-hub-spike-media:inkscape-apt), in the production sandbox recipe.
D=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
cp "$D/ink-task.sh" "$M/out/proj/"
bash "$D/sb.sh" "${IMG:-ai-hub-spike-media:inkscape-apt}" --cwd /out/proj -- "sh /out/proj/ink-task.sh" 2>&1
