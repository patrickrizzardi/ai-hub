#!/usr/bin/env bash
#
# The migration rehearsal: run it before `bun run migrate` on a database whose data matters.
#
#   bash scripts/migrate-rehearse.sh        (on the host, from the checkout whose stack serves the
#                                            database; `bun run migrate:rehearse` runs this same file)
#
# It drives docker compose itself, so it runs on the host, never inside a container:
#  1. asks the server service which database the hub uses (POSTGRES_DB, as `bun run migrate` reads
#     it) and checks the postgres service is the server that database lives on;
#  2. backs that database up with the postgres service's pg_dump (custom format), read-only, into
#     backups/<database>-<UTC time>.dump under the checkout (gitignored), and prints the path first;
#  3. creates a scratch database named hub_rehearsal_<time>_<random> (dropping any earlier run left)
#     and restores the backup into it with pg_restore;
#  4. applies the migrations the real database has not recorded to the scratch copy only, through
#     the repo's own runner, and reports the migrations applied, every table that lost or gained
#     rows, and constraints or indexes that went missing or are not valid (server/database/rehearse.ts);
#  5. drops the scratch database whatever happened. The backup is kept.
# Exit 0: nothing pending, or every pending migration applied with no row lost. Exit 1: a
# migration failed on the copy or lost rows its step did not declare (do not migrate). Exit 2: the
# rehearsal itself could not run.
#
# A worktree's .env.worktree is honoured, so compose reaches that worktree's own stack.

set -euo pipefail

top=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$top"

if ! command -v docker >/dev/null 2>&1; then
  echo "migrate:rehearse drives docker compose, so it runs on the host: bash scripts/migrate-rehearse.sh" >&2
  exit 2
fi

compose=(docker compose)
if [[ -f .env.worktree ]]; then compose+=(--env-file .env --env-file .env.worktree); fi

# Whether a service has a running container that is not a one-off from `compose run`.
running() {
  "${compose[@]}" ps --status running -q "$1" 2>/dev/null |
    xargs -r docker inspect -f '{{index .Config.Labels "com.docker.compose.oneoff"}}' 2>/dev/null |
    grep -qxF False
}

if ! running postgres; then
  echo "The postgres service is not running; start the stack first." >&2
  exit 2
fi
if running server; then
  server=("${compose[@]}" exec -T server)
else
  server=("${compose[@]}" run --rm -T --no-deps server)
fi
rehearse() { "${server[@]}" bun server/database/rehearse.ts "$@"; }

# 1. which database, which user, which server
real='' user='' system_id='' scratch=''
while IFS='=' read -r key value; do
  case "$key" in
    REAL) real=$value ;;
    USER) user=$value ;;
    SYSTEM_ID) system_id=$value ;;
    SCRATCH) scratch=$value ;;
    *) ;;
  esac
done < <(rehearse plan)
for value in "$real" "$user" "$scratch"; do
  if [[ ! $value =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "The server named a database or user this script will not pass on: '$value'" >&2
    exit 2
  fi
done
# the same guard as rehearsal-guards.ts, again here because this script writes to the scratch too
if [[ $scratch != hub_rehearsal_* || $scratch == "$real" ]]; then
  echo "Refusing: '$scratch' is not a rehearsal scratch name distinct from '$real'" >&2
  exit 2
fi
postgres_id=$("${compose[@]}" exec -T postgres psql -U "$user" -d "$real" -tAX \
  -c 'SELECT system_identifier FROM pg_control_system()')
if [[ -z $system_id || $postgres_id != "$system_id" ]]; then
  echo "Refusing: the hub's database ($real) is not on the postgres service, so its pg_dump would back up something else" >&2
  exit 2
fi

# 2. the backup, read-only on the real database
mkdir -p backups
backup="backups/$real-$(date -u +%Y%m%dT%H%M%SZ).dump"
echo "Backup: $top/$backup"
"${compose[@]}" exec -T postgres pg_dump --format=custom --username="$user" --dbname="$real" \
  >"$backup.partial"
mv "$backup.partial" "$backup"
echo "Backed up $real ($(du -h "$backup" | cut -f1))"

# 3. the scratch copy, dropped on any exit from here on
cleanup() {
  local status=$?
  if rehearse drop "$scratch"; then
    echo "Dropped $scratch"
  else
    echo "Could not drop $scratch; the next rehearsal drops it" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
rehearse prepare "$scratch"
"${compose[@]}" exec -T postgres pg_restore --username="$user" --dbname="$scratch" \
  --no-owner --no-privileges --exit-on-error <"$backup"

# 4. the pending migrations, on the copy
set +e
rehearse run "$scratch"
verdict=$?
set -e
exit "$verdict"
