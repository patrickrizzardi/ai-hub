#!/bin/sh
# cspell:words GOMAXPROCS venv
# usage: gate.sh LEASE_DIR COMMAND [ARGS...]
# A heavy run takes one core slot (a flock on a file), then one more if one is free right now and no
# other run is waiting, and runs pinned to their cores. The kernel drops a flock when its holder
# dies, so a SIGKILL frees the slots with no cleanup. A run in line holds a shared flock on
# `waiters`, so the run being admitted can see, without writing anything, whether anyone is behind
# it, and one `ticket-N` file, so a run that has to wait can count the runs ahead of it. A waiting run
# says so once and says once when it starts, and prints nothing in between: a call that is silent and
# idle is returned by the Bash idle watch after five minutes, as for any command. fds 8 (queue), 5
# (waiters), 6 and 4 (tickets) and 9, 7 (slots) must stay below 10: dash opens no higher in a
# redirection, and max slots per run is at most 2 for that reason.
lease=$1
shift

# a run started by a gated run (bun run test starts bun test) already holds its cores
if [ -n "${HUB_HEAVY_CORES-}" ]; then exec "$@"; fi

# the gate's own helpers come from /usr/bin only: PATH holds project folders (node_modules/.bin, a
# venv), which could put their own flock or taskset ahead and skip or fake the gate; the command
# gets the caller's PATH back
commandPath=$PATH
PATH=/usr/bin:/bin

if [ ! -f "$lease/slots" ]; then
  echo "hub: no core slots at $lease; the hub did not prepare them for this launch" >&2
  exit 1
fi
slotCount=$(cat "$lease/slots")
maxSlots=$(cat "$lease/max")
poll=$(cat "$lease/poll")
ticketCount=$(cat "$lease/tickets")

exec 5<"$lease/waiters"
flock -s 5

mine=-1
number=0
while [ "$number" -lt "$ticketCount" ]; do
  exec 6<"$lease/ticket-$number"
  if flock -n 6; then
    mine=$number
    break
  fi
  exec 6<&-
  number=$((number + 1))
done

queued=""
announceWaiting() {
  queued=1
  ahead=0
  number=0
  while [ "$number" -lt "$ticketCount" ]; do
    if [ "$number" -ne "$mine" ]; then
      exec 4<"$lease/ticket-$number"
      if ! flock -n 4; then ahead=$((ahead + 1)); fi
      exec 4<&-
    fi
    number=$((number + 1))
  done
  if [ "$mine" -lt 0 ]; then
    echo "hub: waiting in line for a core slot ($ahead or more ahead)" >&2
  else
    echo "hub: waiting in line for a core slot ($ahead ahead)" >&2
  fi
}

# the wait on the queue lock must be one blocking flock: a flock that times out and is retried goes
# to the back of the kernel's line, so a long wait would reshuffle the queue
exec 8<"$lease/queue"
if ! flock -n 8; then
  announceWaiting
  flock 8
fi

held=""
fd=9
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
    if [ -z "$queued" ]; then announceWaiting; fi
    sleep "$poll"
  fi
done

# one more slot only if one is free this instant and nobody waits behind this run: alone a run gets
# 8 cores, a busy box gives 1 slot
exec 5<&- 6<&-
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
if [ -n "$queued" ]; then echo "hub: started on cores $cores" >&2; fi
PATH=$commandPath
export PATH
exec /usr/bin/taskset -c "$cores" "$@"
