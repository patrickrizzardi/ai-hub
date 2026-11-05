#!/bin/sh
# services-host's entrypoint (Dockerfile): starts rootlesskit, which makes the daemon's user,
# mount and network namespaces and runs namespace-start.sh inside them. The flags are upstream's
# dockerd-entrypoint.sh rootless defaults, without its TCP listener: slirp4netns gives the
# namespace its uplink, --disable-host-loopback keeps this container's own loopback out of the
# namespace's reach, and the builtin port driver publishes service ports on this container's
# interfaces, where the hub connects to services-host:<port>.
set -eu
XDG_RUNTIME_DIR="/run/user/$(id -u)"
export XDG_RUNTIME_DIR
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/.local/share/docker"
# a pid file left by a daemon that was killed would stop the next one starting
find /run -iname 'docker*.pid' -delete || :
exec rootlesskit \
  --net=slirp4netns \
  --mtu=1500 \
  --disable-host-loopback \
  --port-driver=builtin \
  --copy-up=/etc \
  --copy-up=/run \
  /usr/local/lib/services-host/namespace-start.sh
