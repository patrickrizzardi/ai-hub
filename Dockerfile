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
# the toolchains cache (TOOLCHAINS_ROOT, modules/toolchains/paths.ts), and what the Editor keeps
# per project (EDITOR_DATA_ROOT, modules/editor/paths.ts). Created here and owned by bun so the
# projects_data, worktrees_data, toolchains_data and editor_data volumes mounted over them in
# compose.yml start writable; a volume mounted over a folder the image lacks starts root-owned.
RUN mkdir /workspaces /worktrees /toolchains /editor-data \
  && chown bun:bun /workspaces /worktrees /toolchains /editor-data

# The Editor's VS Code server (docs/editor.md), which the hub starts inside a project's sandbox and
# binds read-only from here (OPENVSCODE_ROOT, modules/editor/paths.ts). The release publishes no
# checksum file; the sha256 is the asset digest GitHub's releases API lists for this tarball, pinned
# here so a changed download fails the build. It carries its own Node, which runs on the image's
# glibc. Owned by root, so nothing the hub or an editor runs can change it.
ARG OPENVSCODE_VERSION=1.109.5
ARG OPENVSCODE_SHA256=b433bf4f0227321a7014d8460d10a8f958adc0f45aa79bd889e84e65e8f88363
RUN curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
    --output /tmp/openvscode-server.tar.gz \
    "https://github.com/gitpod-io/openvscode-server/releases/download/openvscode-server-v${OPENVSCODE_VERSION}/openvscode-server-v${OPENVSCODE_VERSION}-linux-x64.tar.gz" \
  && echo "${OPENVSCODE_SHA256}  /tmp/openvscode-server.tar.gz" | sha256sum --check --strict - \
  && mkdir /opt/openvscode-server \
  && tar --extract --gzip --file /tmp/openvscode-server.tar.gz --directory /opt/openvscode-server \
    --strip-components=1 --no-same-owner \
  && rm /tmp/openvscode-server.tar.gz

# No Claude Code CLI is installed here: the agent SDK spawns the binary bundled with it
# (node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude, the version bun.lock pins), and
# the sandbox mounts exactly that path (modules/claude/confine.ts).
USER bun
