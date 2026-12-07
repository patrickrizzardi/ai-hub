#!/bin/sh
# Makes the test keys the tests read, in the folder given, and the authorized_keys lines for the
# keys. Test material for the sshd test service only (compose.test.yml `sshd-test`): the private keys are
# world-readable on purpose, so the server container's tests can read them from the shared volume
# (and copy them to a 0600 file, as the hub does with a real key). Keys already there are kept.
#   generate-fixtures.sh <folder> <path of the probe wrapper on the sshd host>
set -eu

folder="$1"
wrapper="$2"
mkdir -p "$folder"

for name in observe_key admin_key stranger_key; do
  [ -f "$folder/$name" ] || ssh-keygen -q -t ed25519 -N '' -C "sshd-test $name" -f "$folder/$name"
  chmod 644 "$folder/$name" "$folder/$name.pub"
done

# observe may only run the wrapper; admin runs commands but gets no terminal and no forwarding
printf 'command="%s",restrict %s\n' "$wrapper" "$(cat "$folder/observe_key.pub")" >"$folder/authorized_observe"
# forwarding to the server's own loopback only: the MCP tunnel tests need it
printf 'restrict,port-forwarding,permitopen="127.0.0.1:*" %s\n' "$(cat "$folder/admin_key.pub")" >"$folder/authorized_admin"
chmod 644 "$folder/authorized_observe" "$folder/authorized_admin"
