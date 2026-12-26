#!/bin/sh
set -eu

# ssh refuses to start for a uid with no passwd entry, and refuses a key file the running uid does
# not own: the image's user is uid 1000 and the key file on the Dell is owned by uid 1000.

fail() {
  echo "tunnel: $*" >&2
  exit 64
}

is_port() {
  case $1 in
    '' | *[!0-9]*) return 1 ;;
  esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

is_host() {
  case $1 in
    '' | *[!a-zA-Z0-9.-]* | -* | .*) return 1 ;;
  esac
}

: "${DBMCP_BASTION_HOST:?set DBMCP_BASTION_HOST in tunnel.env}"
: "${DBMCP_BASTION_USER:?set DBMCP_BASTION_USER in tunnel.env}"
: "${DBMCP_FORWARDS:?set DBMCP_FORWARDS in tunnel.env, for example 5432:replica.internal:5432}"
bastion_port=${DBMCP_BASTION_PORT:-22}

is_host "$DBMCP_BASTION_HOST" || fail "DBMCP_BASTION_HOST '$DBMCP_BASTION_HOST' is not a host name or IPv4 address"
case $DBMCP_BASTION_USER in
  '' | *[!a-zA-Z0-9_.-]* | -*) fail "DBMCP_BASTION_USER '$DBMCP_BASTION_USER' is not a user name" ;;
esac
is_port "$bastion_port" || fail "DBMCP_BASTION_PORT '$bastion_port' is not a port"
[ -r /run/secrets/bastion_key ] || fail "the bastion key is not readable at /run/secrets/bastion_key"
[ -s /run/dbmcp/known_hosts ] || fail "/run/dbmcp/known_hosts is missing or empty: pin the bastion's host key there"

forward_arguments=
first_listen_port=
for forward in $DBMCP_FORWARDS; do
  old_ifs=$IFS
  IFS=:
  # shellcheck disable=SC2086 -- splitting on ':' is the point
  set -- $forward
  IFS=$old_ifs
  [ $# -eq 3 ] || fail "forward '$forward' is not listenPort:host:port"
  is_port "$1" || fail "forward '$forward': '$1' is not a port"
  is_host "$2" || fail "forward '$forward': '$2' is not a host name or IPv4 address"
  is_port "$3" || fail "forward '$3' is not a port"
  forward_arguments="$forward_arguments -L *:$forward"
  : "${first_listen_port:=$1}"
done
[ -n "$first_listen_port" ] || fail "DBMCP_FORWARDS holds no forward"
echo "$first_listen_port" >/tmp/health_port

ssh_pid=
trap 'kill "$ssh_pid" 2>/dev/null || true; exit 0' TERM INT

delay_seconds=2
while :; do
  started_at=$(date +%s)
  # the forwards are unquoted on purpose: each is one -L argument without spaces
  # shellcheck disable=SC2086
  ssh -F /dev/null -N -T \
    -i /run/secrets/bastion_key -o IdentitiesOnly=yes -o IdentityAgent=none \
    -o UserKnownHostsFile=/run/dbmcp/known_hosts -o StrictHostKeyChecking=yes \
    -o BatchMode=yes -o PasswordAuthentication=no -o ControlMaster=no -o ControlPath=none \
    -o ExitOnForwardFailure=yes -o ConnectTimeout=10 \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -o GatewayPorts=yes \
    -p "$bastion_port" $forward_arguments "$DBMCP_BASTION_USER@$DBMCP_BASTION_HOST" &
  ssh_pid=$!
  wait "$ssh_pid" || true
  ran_seconds=$(($(date +%s) - started_at))
  [ "$ran_seconds" -ge 60 ] && delay_seconds=2
  echo "tunnel: ssh ended after ${ran_seconds}s, reconnecting in ${delay_seconds}s" >&2
  sleep "$delay_seconds" &
  wait $! || true
  delay_seconds=$((delay_seconds * 2))
  [ "$delay_seconds" -gt 30 ] && delay_seconds=30
done
