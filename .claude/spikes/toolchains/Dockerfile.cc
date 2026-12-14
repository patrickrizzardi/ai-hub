# Throwaway: the spike image plus Debian's C compiler and glibc development files, to measure what
# a host linker for Rust (and cgo, node-gyp, Python C extensions) costs in the image.
# Tag the spike image first (hadolint DL3006 refuses an untagged base): docker tag ai-hub-toolchains-spike ai-hub-toolchains-spike:spike
FROM ai-hub-toolchains-spike:spike
USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends gcc libc6-dev \
  && rm -rf /var/lib/apt/lists/*
USER 1000
