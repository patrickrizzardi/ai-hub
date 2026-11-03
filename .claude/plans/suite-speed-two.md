---
status: active
---

# Two tests over the 1 s limit on a loaded host

## Situation

The planning-foundation landing's green-check went red at host load about 20 on two tests this
branch did not change, both timing out just over 1 s:

- `server/test/board-watch.test.ts` "the end-of-task gate > after a resume the next run of a paused
  session is the owner message alone" (1034 ms);
- `server/test/hub-tools.test.ts` "which hub tools an agent is served > the library read tools list
  the owner's items and show one whole, as the Library resolves it" (1016 ms).
  An unhandled "websocket refused" from `server/test/harness.ts:162` appeared in the same run.

### Foundation

- The 1 s suite limit and harness seed helpers (`newProject`, `newAgent`, `newSeat`, `newLine`):
  proven by the earlier speed pass, which this follows.
- shared state: none — test setup only, no product value changes.

### Parked

- `## Main's suite runs near the 1 s limit, so a loaded host fails a random test` fired: this
  landing's only red is two tests it does not own timing out near 1 s.

## Phase 1: make both tests light

For each test: profile what it spends its time on, then cut setup the contract doesn't need
(production writes that can be seeded inserts, extra sockets, real waits, token-meter calls that
can use the stubs the board tests already use). Never add a timeout, never weaken what the test
proves. Find what produced the unhandled websocket refusal (a socket opened after the server shut
down, or never closed) and fix it at its source. Update the parked entry with what changed and
what is left, in the same commit.

## Exit

- Both tests run well under 400 ms alone; the whole suite passes with `bun run test`.
- Commit on branch planning-tool with trailer `Plan-Phase: suite-speed-two#1`.
