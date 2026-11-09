#!/bin/bash
# Run a spike .ts file with the hub image's Bun, worktree read-only at /app. usage: run-bun.sh <file.ts>
W=/home/patrick/development/ai-hub/.claude/worktrees/media-tools-spike
docker run --rm -v "$W:/app:ro" -w /app ai-hub:latest bun "/app/.claude/spikes/media-tools/$1"
