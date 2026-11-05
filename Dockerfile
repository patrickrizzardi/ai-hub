FROM oven/bun:1.4.4

# cspell:words libc

# libatomic1, gcc and libc6-dev are for the toolchains the hub installs (docs/toolchains.md), which
# run inside the sandbox on the image's own libraries: official Node will not start without
# libatomic.so.1, and Rust links with gcc against glibc's development files (as do cgo, node-gyp
# and Python C extensions). Together they add about 304 MB
# (.claude/spikes/toolchains-findings.md §1).
RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git \
    libatomic1 gcc libc6-dev \
  && rm -rf /var/lib/apt/lists/*

# Where project workspaces live (PROJECTS_ROOT, modules/projects/workspace.ts), where sessions'
# git worktrees and the hub-owned repositories live (WORKTREES_ROOT, modules/worktrees/paths.ts),
# and the toolchains cache (TOOLCHAINS_ROOT, modules/toolchains/paths.ts). Created here and owned
# by bun so the projects_data, worktrees_data and toolchains_data volumes mounted over them in
# compose.yml start writable; a volume mounted over a folder the image lacks starts root-owned.
RUN mkdir /workspaces /worktrees /toolchains && chown bun:bun /workspaces /worktrees /toolchains

# No Claude Code CLI is installed here: the agent SDK spawns the binary bundled with it
# (node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude, the version bun.lock pins), and
# the sandbox mounts exactly that path (modules/claude/confine.ts).
USER bun
