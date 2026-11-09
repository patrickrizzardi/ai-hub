#!/bin/sh
# Throwaway: run a shell snippet in a one-off container with the server service's security_opt.
# The worktree is at /app (read-only, as compose binds it), the spike folder read-write at its own
# place under /app and at /spike, the toolchain volume at /toolchains, downloads at /dl.
# IMG picks the image (default ai-hub-spike-shot:2); EXTRA adds docker run flags.
#   IMG=ai-hub-spike-shot:2 sh dr.sh 'command'
WORK=/home/patrick/development/ai-hub/.claude/worktrees/screenshot-spike
S=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad
exec docker run --rm \
  --security-opt seccomp=$WORK/seccomp.json --security-opt apparmor=unconfined --security-opt systempaths=unconfined \
  ${EXTRA:-} \
  -v shotspike-tc:/toolchains \
  -v $WORK:/app:ro \
  -v $WORK/.claude/spikes/screenshot:/app/.claude/spikes/screenshot \
  -v $WORK/.claude/spikes/screenshot:/spike \
  -v $S/dl:/dl:ro -v $S/npm:/npmsrc:ro \
  -w /app \
  --entrypoint sh ${IMG:-ai-hub-spike-shot:2} -c "$1"
