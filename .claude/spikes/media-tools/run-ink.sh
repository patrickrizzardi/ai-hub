#!/bin/bash
# Inkscape 1.4.4 AppImage contents, unpacked, read-only in the sandbox. A symlink named `inkscape`
# to the install's AppRun stands in for what a definition would put on PATH.
D=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike/.claude/spikes/media-tools
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
mkdir -p "$M/out/proj/bin"
ln -sfn /toolchains/inkscape/1.4.4/AppRun "$M/out/proj/bin/inkscape"
cp "$D/ink-task.sh" "$M/out/proj/"
bash "$D/sb.sh" "${IMG:-ai-hub:latest}" --cwd /out/proj --ro /toolchains/inkscape/1.4.4 --path /out/proj/bin \
  -- "sh /out/proj/ink-task.sh" 2>&1
