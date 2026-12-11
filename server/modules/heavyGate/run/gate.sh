#!/bin/sh
# cspell:words GOMAXPROCS
# usage: gate.sh LEASE_DIR COMMAND [ARGS...]
# A heavy run takes one core slot (a flock on a file), then one more if one is free right now and no
# other run is waiting, and runs pinned to their cores. The kernel drops a flock when its holder
# dies, so a SIGKILL frees the slots with no cleanup. A run in line holds a shared flock on
# `waiters`, so the run being admitted can see, without writing anything, whether anyone is behind
# it. fds 8 (queue), 5 (waiters) and 9, 7, 6 (slots) must stay below 10: dash opens no higher in a
# redirection, and max slots per run is at most 3 for that reason.
lease=$1
shift

# a run started by a gated run (bun run test starts bun test) already holds its cores
if [ -n "${HUB_HEAVY_CORES-}" ]; then exec "$@"; fi

if [ ! -f "$lease/slots" ]; then
  echo "hub: no core slots at $lease; the hub did not prepare them for this launch" >&2
  exit 1
fi
slotCount=$(cat "$lease/slots")
maxSlots=$(cat "$lease/max")
poll=$(cat "$lease/poll")
reportSeconds=$(cat "$lease/report-seconds")
reportPolls=$(cat "$lease/report-polls")

exec 5<"$lease/waiters"
flock -s 5
exec 8<"$lease/queue"
# the wait on the queue lock must be one blocking flock: a flock that times out and is retried goes to
# the back of the kernel's line, so a long wait would reshuffle the queue. The reporter closes fds 5
# and 8 (they share the open file descriptions that hold the locks) and leaves within a second of
# this shell ending, however it ended.
waiter=$$
(
  exec 5<&- 8<&-
  elapsed=0
  while kill -0 "$waiter" 2>/dev/null; do
    sleep 1 >/dev/null 2>&1
    elapsed=$((elapsed + 1))
    if [ "$elapsed" -ge "$reportSeconds" ]; then
      elapsed=0
      echo "hub: waiting in line for a core slot (a heavy run is ahead of this one)" >&2
    fi
  done
) &
reporter=$!
flock 8
kill "$reporter" 2>/dev/null
wait "$reporter" 2>/dev/null

held=""
fd=9
waited=0
while [ -z "$held" ]; do
  slot=0
  while [ "$slot" -lt "$slotCount" ]; do
    eval "exec $fd<\"\$lease/slot-$slot\""
    if flock -n "$fd"; then
      held=$slot
      break
    fi
    eval "exec $fd<&-"
    slot=$((slot + 1))
  done
  if [ -z "$held" ]; then
    sleep "$poll"
    waited=$((waited + 1))
    if [ "$waited" -ge "$reportPolls" ]; then
      echo "hub: all $slotCount core slots are busy; this run is next in line" >&2
      waited=0
    fi
  fi
done

# one more slot only if one is free this instant and nobody waits behind this run: alone a run gets
# 8 cores, a busy box gives 1 slot
exec 5<&-
taken=1
if ! flock -n "$lease/waiters" true; then maxSlots=1; fi
fd=7
slot=0
while [ "$taken" -lt "$maxSlots" ] && [ "$slot" -lt "$slotCount" ]; do
  eval "exec $fd<\"\$lease/slot-$slot\""
  if flock -n "$fd"; then
    held="$held $slot"
    taken=$((taken + 1))
    fd=$((fd - 1))
  else
    eval "exec $fd<&-"
  fi
  slot=$((slot + 1))
done
exec 8<&-

cores=""
for slot in $held; do
  cores="${cores:+$cores,}$(cat "$lease/cores-$slot")"
done
count=$(printf "%s\n" "$cores" | tr ',' '\n' | wc -l)

cap() {
  eval "current=\${$1-}"
  case "$current" in
    '' | *[!0-9]*) ;;
    *) if [ "$current" -le "$count" ]; then return; fi ;;
  esac
  export "$1=$count"
}
for variable in RUST_TEST_THREADS NEXTEST_TEST_THREADS CARGO_BUILD_JOBS GOMAXPROCS; do
  cap "$variable"
done
export HUB_HEAVY_CORES="$cores"
exec taskset -c "$cores" "$@"
