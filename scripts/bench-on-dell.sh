#!/usr/bin/env bash
# Runs scripts/bench-endpoints.ts against a copy of the live database inside an isolated hub copy,
# the way the runbook "Prove an AI Hub change on the Dell in an isolated hub copy" does it.
# Usage on the Dell: nohup setsid bash bench-on-dell.sh <branch> >~/<name>.log 2>&1 </dev/null &
# The copy then waits: when ~/<name>.ready exists, put a script at ~/<name>-job.sh (it runs inside
# the copy's server container; its output lands in ~/<name>-job-<n>.out, its exit code in -job-<n>.rc),
# and touch ~/<name>.stop to clean up. Cleanup writes ~/<name>.status last.
# The live hub is only read: pg_dump at nice 19 and the checkout's head. Never start main.ts in the
# copy, which would resume sessions and agents.
# A fresh key cannot open the live secrets, so the job needs `--reseal-secrets` once.
set -u
BRANCH=${1:?branch to clone}
NAME=${2:-hubtest-$(openssl rand -hex 4)}
DIR=~/$NAME
C="docker compose -p $NAME -f compose.yml -f override.yml"
echo "copy name: $NAME"

cleanup() {
  set +e
  docker exec $NAME-server sh -c 'rm -rf /app/node_modules /app/*/node_modules'
  docker rm -f $NAME-server
  (cd $DIR && $C down -v --remove-orphans)
  docker rmi $NAME-hub $NAME-services-host
  rm -rf $DIR
}
trap 'rc=$?; cleanup; echo $rc > ~/$NAME.status' EXIT
set -e

git clone --branch "$BRANCH" "$(git -C /home/patrick/development/ai-hub remote get-url origin)" $DIR
cd $DIR
git merge-base --is-ancestor "$(cd /home/patrick/development/ai-hub && git rev-parse HEAD)" HEAD
cat > .env <<ENVEOF
COMPOSE_PROJECT_NAME=$NAME
POSTGRES_PASSWORD=$(openssl rand -hex 24)
DRAGONFLY_PASSWORD=$(openssl rand -hex 24)
SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')
HUB_HOST_PORT=13200
EDITOR_HOST_PORT=13300
CLIENT_HOST_PORT=15173
POSTGRES_HOST_PORT=15432
ENVEOF
set -a; . ./.env; set +a
cat > override.yml <<ENVEOF
services:
  server: {image: $NAME-hub}
  client: {image: $NAME-hub}
  services-host: {image: $NAME-services-host}
ENVEOF
nice -n 10 docker build -t $NAME-hub .
if $C config | grep -E 'image: ai-hub'; then echo "a service still names ai-hub"; exit 1; fi
$C up -d --no-build --pull never postgres dragonfly
docker update --cpus 2 $NAME-postgres-1
until docker exec $NAME-postgres-1 pg_isready -U admin -d hub; do sleep 2; done
echo "restore start $(date -u +%T)"
docker exec ai-hub-postgres-1 sh -c 'nice -n 19 pg_dump -U "$POSTGRES_USER" -Fc -Z 1 "$POSTGRES_DB"' | docker exec -i $NAME-postgres-1 pg_restore -U admin -d hub --no-owner --exit-on-error
echo "restore done $(date -u +%T)"
docker update --cpus 4 $NAME-postgres-1
docker exec $NAME-postgres-1 psql -U admin -d hub -c 'ANALYZE' >/dev/null
$C run -d --no-deps --pull never -e DB_ADMIN_USER=admin -e DB_ADMIN_PASSWORD=$POSTGRES_PASSWORD -e REDIS_URL=redis://:$DRAGONFLY_PASSWORD@dragonfly:6379 --name $NAME-server server sleep infinity
docker exec $NAME-server bun install --frozen-lockfile
docker exec $NAME-server bun run migrate
touch ~/$NAME.ready
jobs_run=0
while [ ! -e ~/$NAME.stop ]; do
  if [ -e ~/$NAME-job.sh ]; then
    jobs_run=$((jobs_run + 1))
    mv ~/$NAME-job.sh ~/$NAME-job-$jobs_run.sh
    set +e
    docker exec -i $NAME-server bash -s < ~/$NAME-job-$jobs_run.sh > ~/$NAME-job-$jobs_run.out 2>&1
    echo $? > ~/$NAME-job-$jobs_run.rc
    set -e
  fi
  sleep 3
done
