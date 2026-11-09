#!/bin/bash
# One sandboxed command in a one-off container, with the server's security_opt, user bun, the
# worktree at /app (read-only), the unpacked tools at /toolchains (read-only) and a writable /out.
# usage: sb.sh <image> <sandbox-run.ts args...> -- '<shell script>'
IMG="$1"; shift
W=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike
M=/tmp/claude-1000/-home-patrick-development-ai-hub/27e9f9ed-7f2e-4f40-bbda-ddd7395b79ae/scratchpad/media
mkdir -p "$M/out"
exec docker run --rm \
  --security-opt "seccomp=$W/seccomp.json" --security-opt apparmor=unconfined --security-opt systempaths=unconfined \
  -v "$W:/app:ro" -v "$M/tc:/toolchains:ro" -v "$M/out:/out" -w /app "$IMG" \
  bun /app/.claude/spikes/media-tools/sandbox-run.ts "$@"
