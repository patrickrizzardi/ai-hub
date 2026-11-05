#!/bin/sh
# Runs inside rootlesskit's namespaces (entrypoint.sh), as uid 0 of the daemon's user namespace,
# before dockerd starts. rootlesskit makes a fresh network namespace on every start, so the rules
# below go into empty tables each time.
#
# Service containers may not open new connections out of their bridge: not to the hub, not to the
# host's listeners, not to the internet. A packet a container sends on a bridge (docker0, or a
# br-* network) that would open a connection is dropped in mangle PREROUTING, a table dockerd never
# writes, so none of its own FORWARD rules can get ahead of this one. A connection that comes in to
# a service through its published port is opened from the namespace's side, and its replies are
# ESTABLISHED, so it passes. Image pulls are dockerd's own connections, not a container's, and pass
# too. A rule that cannot be added stops the start, so the daemon never runs without it.
set -eu
for table in iptables ip6tables; do
  for bridge in docker0 'br-+'; do
    "$table" -t mangle -A PREROUTING -i "$bridge" -m conntrack --ctstate NEW -j DROP
  done
done
# The socket belongs to the daemon (uid 2000 outside) and group root here, which is gid 2000
# outside: the hub joins that group (compose.yml group_add). Service containers never see /sock.
exec dockerd --host=unix:///sock/docker.sock --group=root
