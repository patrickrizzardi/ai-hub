FROM oven/bun:1.4.4

RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git \
  && rm -rf /var/lib/apt/lists/*

# Where project workspaces live (PROJECTS_ROOT, modules/projects/workspace.ts). Created here and
# owned by bun so the projects_data volume mounted over it in compose.yml starts writable.
RUN mkdir /workspaces && chown bun:bun /workspaces

# The embedding model that matches RELEVANCE rules to a message (server/modules/relevance/). Baked in
# here, outside /app (compose bind-mounts the project over it), so the hub never downloads at runtime.
# bake.ts downloads the files at a pinned commit and checks their hashes; bakeCheck.ts then loads
# them offline in a new process, so a broken bake fails the build. The install is the lockfile's own,
# so the library that loads them is the version the hub runs; /bake and its package cache are
# removed in the same layer, leaving only the model files.
COPY package.json bun.lock /bake/
COPY server/modules/relevance/model.ts server/modules/relevance/embedder.ts server/modules/relevance/bake.ts server/modules/relevance/bakeCheck.ts /bake/
RUN cd /bake \
  && BUN_INSTALL_CACHE_DIR=/bake/cache bun install --frozen-lockfile --production \
  && bun bake.ts \
  && bun bakeCheck.ts \
  && chmod -R a+rX /opt/models \
  && rm -rf /bake

USER bun
ENV PATH="/home/bun/.local/bin:${PATH}"

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN curl -fsSL https://claude.ai/install.sh | bash \
  && claude --version
