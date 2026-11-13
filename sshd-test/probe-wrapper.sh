#!/bin/sh
# The observe user's forced command (authorized_keys `command=`): whatever the client asked for
# arrives in SSH_ORIGINAL_COMMAND and runs only as `probe <name>` for a probe that exists in
# PROBES_DIR. Anything else is refused with 126, and nothing of the request is ever handed to a
# shell: the name is checked against a closed alphabet first.
set -eu

refuse() {
  echo "refused: $1" >&2
  exit 126
}

request="${SSH_ORIGINAL_COMMAND:-}"
case "$request" in
  'probe '*) name="${request#probe }" ;;
  *) refuse "not a probe" ;;
esac

case "$name" in
  '' | *[!a-z0-9-]*) refuse "not a probe name" ;;
esac

probe="${PROBES_DIR:-/opt/probes}/$name"
[ -x "$probe" ] || refuse "no such probe"
exec "$probe"
