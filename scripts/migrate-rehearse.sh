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
#     backups/<database>-<UTC time>-<random>.dump under the checkout (ignored by the backups/.gitignore this script writes, readable by this
#     user only), and prints the path first. What pg_dump and pg_restore write to stderr goes to the
#     .log beside the dump (readable by this user only), never to the screen: its DETAIL and CONTEXT
#     lines carry rows. A failure prints only their "error:" lines (print_errors) and the log's path;
#  3. creates a scratch database named hub_rehearsal_<time>_<random>, its time taken once the
#     backup is done (dropping any an earlier run left), and restores the backup into it with
#     pg_restore;
#  4. applies the migrations the real database has not recorded to the scratch copy only, one at a
#     time, through the repo's own runner, and judges each against its step's declarations: tables
#     (unlogged, row level security), columns (type, nullability, default), keys, row counts, every
#     value (matched by key), sequences, constraints, indexes, triggers (and whether they fire) and
#     functions before and after it (server/database/rehearse.ts);
#  5. drops the scratch database whatever happened. The backup is kept.
# Exit 0: nothing pending, or every pending migration applied and changed nothing its step does not
# declare. Exit 1: a migration failed on the copy or made an undeclared change, or the backup or the
# restore failed (do not migrate). Exit 2: the rehearsal itself could not run, or the database is
# ahead of this checkout.
#
# A worktree's .env.worktree is honoured, so compose reaches that worktree's own stack.

set -euo pipefail
# Before anything is created: the backup holds every row of the hub, so only this user reads it.
umask 077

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

# 1. which database, which user, which server (exit 2 when the database is ahead of this checkout)
plan_out=$(rehearse plan) || exit $?
real='' user='' system_id=''
while IFS='=' read -r key value; do
  case "$key" in
    REAL) real=$value ;;
    USER) user=$value ;;
    SYSTEM_ID) system_id=$value ;;
    *) ;;
  esac
done <<<"$plan_out"
for value in "$real" "$user"; do
  if [[ ! $value =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "The server named a database or user this script will not pass on: '$value'" >&2
    exit 2
  fi
done
if ! postgres_id=$("${compose[@]}" exec -T postgres psql -U "$user" -d "$real" -tAX \
  -c 'SELECT system_identifier FROM pg_control_system()'); then
  echo "The rehearsal did not run: the postgres service would not say which server it is." >&2
  exit 2
fi
if [[ -z $system_id || $postgres_id != "$system_id" ]]; then
  echo "Refusing: the hub's database ($real) is not on the postgres service, so its pg_dump would back up something else" >&2
  exit 2
fi

cat <<HEADER
Migration rehearsal of $real
Compared on a copy, migration by migration: tables (unlogged, row level security); columns (type,
nullability, default); keys; rows (the count, and every value, matched on the key before); sequences
(where each stands, against the highest value of every column it is owned by or whose default draws
from it, and who owns it); constraints; indexes; triggers (and whether they fire); functions.
Not compared, because the copy cannot show them: owners and privileges (restored with --no-owner
--no-privileges), ALTER DATABASE settings, roles, and the real database's live locks and traffic
(a migration that would wait on a lock, or run long under load, runs alone on the copy).
Not compared yet: views, materialized views, enums, domains, extensions, row level security
policies, schemas other than public, and collations.
HEADER

# Removes a partial backup, and drops the scratch copy once it exists, on any exit from here on.
partial='' scratch_made=''
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n $partial && -e $partial ]]; then rm -f -- "$partial"; fi
  if [[ -n $scratch_made ]]; then
    if rehearse drop "$scratch"; then
      echo "Dropped $scratch"
    else
      echo "Could not drop $scratch; the next rehearsal drops it" >&2
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# 2. the backup, read-only on the real database. Only this user may read backups/ and what is in
# it, the dumps of earlier runs included.
# backups/ ignores itself: a .gitignore of '*' inside it keeps every dump and log out of git whatever
# the repository's own .gitignore says, and out of a `git add .` run from the checkout root.
if ! mkdir -p backups || ! chmod 700 backups || ! { [ -f backups/.gitignore ] || printf '*\n' >backups/.gitignore; } ||
  ! tightened=$(find backups -maxdepth 1 -type f \( -name '*.dump' -o -name '*.log' \) ! -perm 600 -print -exec chmod 600 {} + | wc -l); then
  echo "The rehearsal did not run: backups/ and the dumps in it could not be made readable by this user only." >&2
  exit 2
fi
if ((tightened > 0)); then echo "Made $tightened earlier backup(s) and log(s) in backups/ readable by this user only"; fi
suffix=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
backup="backups/$real-$(date -u +%Y%m%dT%H%M%SZ)-$suffix.dump"
partial="$backup.partial"
log="${backup%.dump}.log"
echo "Backup: $top/$backup"

# What of the log a failure may print: only the tool's own "error:" lines, with anything from
# CONTEXT, DETAIL, HINT or "Command was:" on cut off, and each cut at the first quote after the
# server's "ERROR:" (the message that quotes a value it refused). The DETAIL line (the failing row),
# CONTEXT (the COPY line) and the statement stay in the log.
print_errors() {
  local tool=$1
  grep -E "^$tool: error:" -- "$log" |
    sed -E -e 's/[[:space:]]*(CONTEXT|DETAIL|HINT):.*$//' -e 's/[[:space:]]*Command was:.*$//' \
      -e "s/(ERROR:[^\"']*)[\"'].*\$/\\1<removed>/" >&2 || true
  echo "The full $tool output is in $top/$log (readable by you only; it can hold rows of $real)." >&2
}

# noclobber: the redirect fails rather than write over a file of the same name
if ! (set -o noclobber && "${compose[@]}" exec -T postgres pg_dump --format=custom \
  --username="$user" --dbname="$real" >"$partial" 2>"$log"); then
  print_errors pg_dump
  echo "REHEARSAL FAILED at step 2, the backup: pg_dump of $real did not finish. Nothing was migrated; do not run bun run migrate on $real." >&2
  exit 1
fi
# a hard link fails when the name is taken, so a finished backup is never overwritten
if ! ln -- "$partial" "$backup"; then
  echo "REHEARSAL FAILED at step 2, the backup: $backup already exists. Run the rehearsal again." >&2
  exit 1
fi
rm -f -- "$partial"
partial=''
echo "Backed up $real ($(du -h "$backup" | cut -f1))"

# 3. the scratch copy, named only now: a sweep counts a scratch's age from the time in its name, so
# a name taken before a long dump would make this run's scratch look old to a run beside it
if ! name_out=$(rehearse name); then
  echo "The rehearsal did not run: no scratch name. The backup is kept: $top/$backup" >&2
  exit 2
fi
scratch=''
while IFS='=' read -r key value; do
  if [[ $key == SCRATCH ]]; then scratch=$value; fi
done <<<"$name_out"
# the same guard as rehearsal-guards.ts, again here because this script writes to the scratch too
if [[ ! $scratch =~ ^hub_rehearsal_[a-z0-9_]+$ || $scratch == "$real" ]]; then
  echo "Refusing: '$scratch' is not a rehearsal scratch name distinct from '$real'" >&2
  exit 2
fi
scratch_made=yes
rehearse prepare "$scratch"
if ! "${compose[@]}" exec -T postgres pg_restore --username="$user" --dbname="$scratch" \
  --no-owner --no-privileges --exit-on-error <"$backup" 2>>"$log"; then
  print_errors pg_restore
  echo "REHEARSAL FAILED at step 3, the restore: pg_restore of $backup into $scratch did not finish. Nothing was migrated; do not run bun run migrate on $real until the rehearsal passes." >&2
  exit 1
fi

# a clean dump and restore leave an empty log; anything else they wrote is kept, unprinted
if [[ -s $log ]]; then
  echo "pg_dump or pg_restore wrote warnings; they are in $top/$log (readable by you only)."
else
  rm -f -- "$log"
fi

# 4. the pending migrations, on the copy
set +e
rehearse run "$scratch"
verdict=$?
set -e
exit "$verdict"
