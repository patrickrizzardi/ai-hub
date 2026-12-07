#!/bin/bash
# usage: start.sh <userdata-dir> <port>
mkdir -p "$1" /tmp/run/ext
exec /tmp/ovs/node /tmp/ovs/out/server-main.js --host 127.0.0.1 --port "$2" --without-connection-token \
  --server-base-path /L1 --default-workspace /tmp/run/ws.code-workspace \
  --extensions-dir /tmp/run/ext --user-data-dir "$1" --disable-workspace-trust --telemetry-level off \
  --reconnection-grace-time 300
