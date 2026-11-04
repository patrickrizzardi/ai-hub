FROM oven/bun:1.4.4

RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git \
  && rm -rf /var/lib/apt/lists/*

# Where project workspaces live (PROJECTS_ROOT, modules/projects/workspace.ts) and where sessions'
# git worktrees and the hub-owned repositories live (WORKTREES_ROOT, modules/worktrees/paths.ts).
# Created here and owned by bun so the projects_data and worktrees_data volumes mounted over them
# in compose.yml start writable; a volume mounted over a folder the image lacks starts root-owned.
RUN mkdir /workspaces /worktrees && chown bun:bun /workspaces /worktrees

# No Claude Code CLI is installed here: the agent SDK spawns the binary bundled with it
# (node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude, the version bun.lock pins), and
# the sandbox mounts exactly that path (modules/claude/confine.ts).
USER bun
