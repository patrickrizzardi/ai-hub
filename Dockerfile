FROM oven/bun:1.4.4

RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git \
  && rm -rf /var/lib/apt/lists/*

# Where project workspaces live (PROJECTS_ROOT, modules/projects/workspace.ts). Created here and
# owned by bun so the projects_data volume mounted over it in compose.yml starts writable.
RUN mkdir /workspaces && chown bun:bun /workspaces

# No Claude Code CLI is installed here: the agent SDK spawns the binary bundled with it
# (node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude, the version bun.lock pins), and
# the sandbox mounts exactly that path (modules/claude/confine.ts).
USER bun
