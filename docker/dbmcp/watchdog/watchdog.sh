#!/bin/sh
set -eu

# The database's own statement_timeout is a per-session default that a query can lift
# (set_config('statement_timeout', '0', false)); this loop ends what the timeout no longer bounds.
# KILL_AFTER_SECONDS sits 5 s above the 60 s statement_timeout so the database's timeout always
# fires first and only a query that lifted it is caught here.
POLL_SECONDS=2
KILL_AFTER_SECONDS=65
WATCHED_ROLE=dbmcp_ro

: "${DBMCP_KILLER_HOST:?set DBMCP_KILLER_HOST in watchdog.env}"
: "${DBMCP_KILLER_PORT:?set DBMCP_KILLER_PORT in watchdog.env}"
: "${DBMCP_KILLER_DATABASE:?set DBMCP_KILLER_DATABASE in watchdog.env}"
: "${DBMCP_KILLER_USER:?set DBMCP_KILLER_USER in watchdog.env}"
: "${DBMCP_KILLER_PASSWORD:?set DBMCP_KILLER_PASSWORD in watchdog.env}"
export PGPASSWORD=$DBMCP_KILLER_PASSWORD
export PGSSLMODE=${DBMCP_KILLER_SSLMODE:-prefer}
export PGCONNECT_TIMEOUT=5

kill_query="SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
  WHERE usename = '$WATCHED_ROLE' AND backend_type = 'client backend' AND pid <> pg_backend_pid()
  AND ((state = 'active' AND now() - query_start > interval '$KILL_AFTER_SECONDS seconds')
    OR (state LIKE 'idle in transaction%' AND now() - state_change > interval '$KILL_AFTER_SECONDS seconds'))"

while :; do
  if killed=$(psql -X -q -A -t -v ON_ERROR_STOP=1 \
    -h "$DBMCP_KILLER_HOST" -p "$DBMCP_KILLER_PORT" -d "$DBMCP_KILLER_DATABASE" -U "$DBMCP_KILLER_USER" \
    -c "$kill_query"); then
    touch /tmp/heartbeat
    [ "$killed" = 0 ] || echo "watchdog: ended $killed backend(s) of $WATCHED_ROLE past ${KILL_AFTER_SECONDS}s"
  else
    echo "watchdog: the kill query failed; no heartbeat" >&2
  fi
  sleep "$POLL_SECONDS"
done
