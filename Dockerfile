FROM oven/bun:1.4.4

RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git \
  && rm -rf /var/lib/apt/lists/*

# Where project workspaces live (PROJECTS_ROOT, modules/projects/workspace.ts). Created here and
# owned by bun so the projects_data volume mounted over it in compose.yml starts writable.
RUN mkdir /workspaces && chown bun:bun /workspaces

USER bun
ENV PATH="/home/bun/.local/bin:${PATH}"

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN curl -fsSL https://claude.ai/install.sh | bash \
  && claude --version
