#!/bin/sh
# Runs inside services-host (DOCKER_HOST=unix:///sock/docker.sock): starts each service with a
# generated password, a named volume, a memory cap and a health check, and prints seconds from
# `docker run` to healthy. Passwords go to /sock/spike-passwords.env for the provisioning step.
set -eu
pw() { head -c 24 /dev/urandom | base64 | tr -d '/+='; }
PG=$(pw); M84=$(pw); M57=$(pw); DF=$(pw)
umask 077
printf 'PG=%s\nM84=%s\nM57=%s\nDF=%s\n' "$PG" "$M84" "$M57" "$DF" > /sock/spike-passwords.env

wait_healthy() {
  start=$1; name=$2
  while :; do
    s=$(docker inspect -f '{{.State.Health.Status}}' "$name")
    [ "$s" = healthy ] && break
    [ "$s" = unhealthy ] && { echo "$name UNHEALTHY"; return 1; }
    sleep 0.2
  done
  end=$(date +%s.%N)
  echo "$name healthy after $(awk "BEGIN { printf \"%.1f\", $end - $start }")s (memory=$(docker inspect -f '{{.HostConfig.Memory}}' "$name"))"
}

t=$(date +%s.%N)
docker run -d --name pg17 --memory 512m -e POSTGRES_PASSWORD="$PG" \
  -v pg17_data:/var/lib/postgresql/data -p 15432:5432 \
  --health-cmd 'pg_isready -U postgres -h 127.0.0.1' --health-interval 1s --health-start-interval 200ms --health-start-period 120s --health-retries 3 \
  postgres:17 >/dev/null
wait_healthy "$t" pg17

t=$(date +%s.%N)
docker run -d --name my84 --memory 768m -e MYSQL_ROOT_PASSWORD="$M84" \
  -v my84_data:/var/lib/mysql -p 13306:3306 \
  --health-cmd 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -h127.0.0.1 -uroot -e "select 1"' --health-interval 1s --health-start-interval 200ms --health-start-period 180s --health-retries 3 \
  mysql:8.4 >/dev/null
wait_healthy "$t" my84

t=$(date +%s.%N)
docker run -d --name my57 --memory 768m -e MYSQL_ROOT_PASSWORD="$M57" \
  -v my57_data:/var/lib/mysql -p 13307:3306 \
  --health-cmd 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -h127.0.0.1 -uroot -e "select 1"' --health-interval 1s --health-start-interval 200ms --health-start-period 180s --health-retries 3 \
  mysql:5.7 >/dev/null
wait_healthy "$t" my57

t=$(date +%s.%N)
docker run -d --name dfly --memory 512m -e DFLY_requirepass="$DF" \
  -v dfly_data:/data -p 16379:6379 \
  --health-cmd 'redis-cli -a "$DFLY_requirepass" --no-auth-warning ping | grep -q PONG' --health-interval 1s --health-start-interval 200ms --health-start-period 60s --health-retries 3 \
  docker.dragonflydb.io/dragonflydb/dragonfly:v1.30.0 --maxmemory=256mb --proactor_threads=1 >/dev/null
wait_healthy "$t" dfly
