#!/bin/sh
# Runs inside services-host: stops each service (volume kept), starts it again, and prints seconds
# from `docker start` to healthy plus the published port before and after.
set -eu
for name in pg17 my84 my57 dfly; do
  before=$(docker port "$name" | head -1)
  docker stop "$name" >/dev/null
  t=$(date +%s)
  docker start "$name" >/dev/null
  while [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" != healthy ]; do sleep 0.2; done
  echo "$name warm healthy after $(( $(date +%s) - t ))s; port before: $before, after: $(docker port "$name" | head -1); ip after: $(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$name")"
done
