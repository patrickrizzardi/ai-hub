FROM oven/bun:1.4.4

# cspell:words poppler lname pgdg lzstd ltinfo lxml libpolly libclang libzstd libncurses libxml libtinfo libstdc llvm libc libgbm libllvm libz mesa gallium libnspr libnss libatk libdbus libxcomposite libxdamage libxext libxfixes libx libxrandr libxcb libasound libatspi libxkbcommon libgl libsm libegl unsquashfs EEVEE

# openssh-client is host access's transport (server/modules/hostAccess): the stock ssh programs, run
# as child processes by the hub. They are moved out of /usr/bin into /opt/hub-ssh right after the
# install: the agent sandbox mounts /usr and /etc and nothing else of the image, so a program under
# /usr would be a network client in every agent's Bash. The hub calls them by that absolute path.
# libatomic1, gcc and libc6-dev are for the toolchains the hub installs (docs/toolchains.md), which
# run inside the sandbox on the image's own libraries: official Node will not start without
# libatomic.so.1, and Rust links with gcc against glibc's development files (as do cgo, node-gyp
# and Python C extensions). Together they add about 304 MB
# (.claude/spikes/toolchains-findings.md §1).
RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git openssh-client \
    libatomic1 gcc libc6-dev \
  && mkdir /opt/hub-ssh \
  && mv /usr/bin/ssh /usr/bin/ssh-* /usr/bin/scp /usr/bin/sftp /opt/hub-ssh/ \
  && rm -rf /var/lib/apt/lists/*

# postgresql-client-16 from the PostgreSQL project's own apt repository (Debian 13 ships only 17):
# pg_dump of the database backup (server/modules/backup/, docs/backup.md) must be the major version
# of the compose stack's postgres:16 or newer, and 16 is the one that restores into it exactly. Like
# the ssh programs above, its programs are moved out of /usr (psql is a network client) into
# /opt/hub-pg, which the hub calls by that absolute path (HUB_PG_BIN_DIR in
# server/modules/backup/dump.ts, which overrides it); the /usr/bin links that pointed at them are
# deleted. The repository's key is fetched over https from postgresql.org at build time.
RUN install -d /usr/share/postgresql-common/pgdg \
  && curl --fail --silent --show-error --location \
    --output /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  && . /etc/os-release \
  && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-16 \
  && mv /usr/lib/postgresql/16/bin /opt/hub-pg \
  && find /usr/bin -lname '*pg_wrapper*' -delete \
  && /opt/hub-pg/pg_dump --version \
  && rm -rf /var/lib/apt/lists/*

# The shared libraries the Playwright toolchain's chromium-headless-shell links against
# (docs/toolchains.md, "Playwright"): 17 packages, 46 with what they depend on, about +314 MB, of
# which libgbm1's hard dependency on mesa-libgallium brings libllvm19 (127 MB) and libz3-4 (27 MB).
# They are in the image, not in the toolchain's folder, because the loader finds a program's
# libraries in the image and a launch may not set LD_LIBRARY_PATH. Installed whole, with no
# --force-depends and no stubs, so apt stays consistent for every later layer
# (.claude/spikes/screenshot-findings.md section 2, variant A).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    libglib2.0-0t64 libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libdbus-1-3 \
    libx11-6 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libgbm1 libxcb1 \
    libxkbcommon0 libasound2t64 libatspi2.0-0t64 \
  && rm -rf /var/lib/apt/lists/*

# What the media toolchains and ImageMagick need from the image (docs/toolchains.md, "The image" and
# "ImageMagick"):
#  - xz-utils: the hub unpacks Blender's and ffmpeg's .tar.xz with `xz -dc` in front of tar;
#  - squashfs-tools: `unsquashfs` unpacks Inkscape's AppImage at its ELF-computed offset, so the
#    hub never runs the vendor's AppImage runtime;
#  - libgl1, libice6, libsm6: the libraries Blender's main binary links that the layer above lacks;
#    libegl1 is EEVEE's (it brings libegl-mesa0, Mesa's EGL driver): without it EEVEE aborts with
#    "Couldn't open libEGL.so.1" (Cycles does not need it);
#  - imagemagick: Debian's own package, an image tool like git and curl, not a toolchain. Its
#    policy.xml replaces the packaged one (docker/imagemagick-policy.xml says what it refuses), and the
#    build fails unless that policy is in force: docker/imagemagick-policy-check.sh runs attacks that
#    only the hub's policy stops (an MSL script, a pipe write, a canvas past the size limit), which
#    Debian's own policy lets through, so a policy that was never copied in or was widened breaks the
#    build, not an agent's sandbox.
# Blender's libraries share Mesa with the layer above, so they add little
# (.claude/spikes/media-tools-findings.md section 3).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    xz-utils squashfs-tools libgl1 libice6 libsm6 libegl1 imagemagick \
  && rm -rf /var/lib/apt/lists/*
COPY docker/imagemagick-policy.xml /etc/ImageMagick-7/policy.xml
RUN --mount=type=bind,source=docker/imagemagick-policy-check.sh,target=/policy-check.sh \
  sh /policy-check.sh

# LLVM 18 for builds against llvm-sys 181: Debian 13's own
# llvm-18-dev, clang-18, libclang-rt-18-dev and libpolly-18-dev, which link libtinfo.so.6 (the image
# has no libtinfo5, which LLVM's release archives need). The dev packages bring the static link's -lz -lzstd -ltinfo
# -lxml2 and libz3 (`llvm-config --link-static --system-libs`) and libstdc++.so
# (libstdc++-14-dev, clang-18's dependency); the image's gcc has no g++, so it had none.
# libclang-rt-18-dev is the compiler-rt runtime clang's sanitizers link (-fsanitize=address, the
# other sanitizers, the fuzzer, profile and builtins), under /usr/lib/llvm-18/lib/clang/18/lib/linux.
# Adds 814 MiB installed (41 packages, the Installed-Size of trixie's Packages index) and 129 MiB
# to download. libclang-rt-18-dev alone is 43,376 kB installed; on amd64 it also depends on
# lib32stdc++6, libc6-i386 and lib32gcc-s1 (the 32-bit runtime, 15,297 kB installed), so the
# sanitizer runtime adds 57 MiB installed (58,673 kB) and 6.6 MiB to download.
# LLVM_SYS_181_PREFIX=/usr/lib/llvm-18 is not an ENV here: an agent's environment holds only the
# hub's PATH and HOME (modules/claude/settings.ts cliEnv), so the Rust toolchain's launch sets it
# (modules/toolchains/definitions/rust.ts).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    llvm-18-dev clang-18 libclang-rt-18-dev libpolly-18-dev zlib1g-dev libzstd-dev libncurses-dev \
    libxml2-dev \
  && rm -rf /var/lib/apt/lists/*

# The everyday tools an agent's Bash keeps missing, from Debian's own repository like the layers
# above (the base image is the pin; apt versions follow it): python3 for scripts, patch for diffs,
# poppler-utils for pdftotext and the other PDF readers, procps for ps, pgrep and free. Like the
# other tools here they sit under /usr, which the agent sandbox mounts. python3 is the image's own
# interpreter, not a toolchain: no pip, no virtual environments.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 patch poppler-utils procps \
  && rm -rf /var/lib/apt/lists/*

# Where project workspaces live (PROJECTS_ROOT, modules/projects/workspace.ts), where sessions'
# git worktrees and the hub-owned repositories live (WORKTREES_ROOT, modules/worktrees/paths.ts),
# the toolchains cache (TOOLCHAINS_ROOT, modules/toolchains/paths.ts), and what the Editor keeps
# per project (EDITOR_DATA_ROOT, modules/editor/paths.ts), and the proof recordings (PROOF_DATA_ROOT,
# modules/artifacts/proof/paths.ts), and the frozen pages of shared artifacts (SHARE_DATA_ROOT,
# modules/artifacts/share/snapshotFiles.ts). Created here and owned by bun so the projects_data,
# worktrees_data, toolchains_data, editor_data, proof_data and share_data volumes mounted over them in
# compose.yml start writable; a volume mounted over a folder the image lacks starts root-owned.
RUN mkdir /workspaces /worktrees /toolchains /editor-data /proof-data /share-data /share-inbox \
  && chown bun:bun /workspaces /worktrees /toolchains /editor-data /proof-data /share-data \
  && chown 65532:65532 /share-inbox

# The Editor's VS Code server (docs/editor.md), which the hub starts inside a project's sandbox and
# binds read-only from here (OPENVSCODE_ROOT, modules/editor/paths.ts). The release publishes no
# checksum file; the sha256 is the asset digest GitHub's releases API lists for this tarball, pinned
# here so a changed download fails the build. It carries its own Node, which runs on the image's
# glibc. Owned by root, so nothing the hub or an editor runs can change it. The empty
# extensions/hub-presence folder is the mount point the hub binds its presence extension onto at each
# launch (modules/editor/launch.ts): a mount point cannot be made inside the read-only bind of this
# install, so it has to exist here.
ARG OPENVSCODE_VERSION=1.109.5
ARG OPENVSCODE_SHA256=b433bf4f0227321a7014d8460d10a8f958adc0f45aa79bd889e84e65e8f88363
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
    --output /tmp/openvscode-server.tar.gz \
    "https://github.com/gitpod-io/openvscode-server/releases/download/openvscode-server-v${OPENVSCODE_VERSION}/openvscode-server-v${OPENVSCODE_VERSION}-linux-x64.tar.gz" \
  && echo "${OPENVSCODE_SHA256}  /tmp/openvscode-server.tar.gz" | sha256sum --check --strict - \
  && mkdir /opt/openvscode-server \
  && tar --extract --gzip --file /tmp/openvscode-server.tar.gz --directory /opt/openvscode-server \
    --strip-components=1 --no-same-owner \
  && mkdir /opt/openvscode-server/extensions/hub-presence \
  && rm /tmp/openvscode-server.tar.gz
SHELL ["/bin/sh", "-c"]

# No Claude Code CLI is installed here: the agent SDK spawns the binary bundled with it
# (node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude, the version bun.lock pins), and
# the sandbox mounts exactly that path (modules/claude/confine.ts).
USER 1000
