#!/bin/sh
# Starts the sshd test service: makes the test keys and the host key if the volume and the container
# lack them, writes what the tests read into /fixtures, and runs sshd in the foreground.
# /fixtures/ready appears last, once everything the tests read is in place (the healthcheck waits
# for it).
set -eu

fixtures=/fixtures
rm -f "$fixtures/ready"
generate-fixtures.sh "$fixtures" /usr/local/bin/probe-wrapper

[ -f /etc/ssh/ssh_host_ed25519_key ] || ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key

mkdir -p /etc/ssh/authorized_keys
cp "$fixtures/authorized_observe" /etc/ssh/authorized_keys/observe
cp "$fixtures/authorized_admin" /etc/ssh/authorized_keys/admin
cp "$fixtures/authorized_admin" /etc/ssh/authorized_keys/denied
chmod 644 /etc/ssh/authorized_keys/*

# the host key as a pinned `<type> <base64>` line, the target's hostKey in the tests
cut -d ' ' -f 1,2 /etc/ssh/ssh_host_ed25519_key.pub >"$fixtures/host_key"
chmod 644 "$fixtures/host_key"
# the uid the admin account logs in as: the container's own, which is not the tests' uid (the server
# container's user has another one); what `id -u` answers over the login
id -u admin >"$fixtures/admin_uid"
chmod 644 "$fixtures/admin_uid"
touch "$fixtures/ready"

exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config.test
