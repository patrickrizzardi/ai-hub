FROM oven/bun:1.4.4

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

USER bun
ENV PATH="/home/bun/.local/bin:${PATH}"

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN curl -fsSL https://claude.ai/install.sh | bash \
  && claude --version
