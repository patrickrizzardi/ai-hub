---
status: active
sessions:
  - 0c6b85ad-b44e-42de-b293-9e95d7749b3b
---

# Execution, slice 1: backbrief at accept, and acceptance checks the hub runs

## Situation

The spec is the Execution section of `.claude/plans/planning-tool-decisions.md` (Build status item
2). Today a worker accepts a card with only its id, proves done by its own `move_task`, and can edit
the card's `exitTest` and `notes`, which is where the planner's acceptance checks land as free text.
Nothing runs a check. The landscape is in this plan's first commit message.

Deliverable: a planned card's acceptance checks are stored where the worker can't edit them, the hub
runs the command checks itself when the worker finishes, and the card reaches done only when they
pass (or a human approves a human check). A worker accepting a card states the task in its own
words, how it will do it, and what is ambiguous; the leader sees that before work starts when the
card is high-risk or the ambiguity list is not empty.

### Foundation

- Board moves, permissions, history and wakes (`server/modules/board/*`): proven by
  server/test/board-*.test.ts and the live board smokes.
- Leader filing and owner approval (`fileForLead`, `fileForOwner`, `ownerDecision`, `leadDecision`,
  `askerOf`): proven by board-moves and plan-tools tests and the decoy smoke reruns.
- The planner's O9/O10 card commit (`server/modules/planning/rapid.ts` `cardInput`): proven by
  plan-tools tests and the decoy smoke.
- The hub running a project command in a workspace: unproven → spike in phase 1. Agents run under
  bwrap (`server/modules/claude/confine.ts` `sandboxArgs`), proven by live runs; the hub has only ever
  spawned read-only `git` (`server/modules/git/git.ts`).
- shared state: a card's checks and each check run's result, owned by the server (Postgres rows,
  versioned writes, rowUpdated frames); the worker and client only read them. Proof: an integration
  test where the worker's edit to a check is refused and the run result is read back over REST.

### Parked

- `## Agent sandbox: what the confinement leaves open` fired for the runner: a hub-run check uses
  the same sandbox recipe as an agent, so it opens nothing an agent's own Bash call doesn't
  already have (shared network, the superuser database role). Not fixed here; the runner must not
  widen it (no hub environment, no extra binds).
- `## Task board: review leftovers` waiting: card text reaching watchers as an injection channel; the
  checks become hub-owned text, which narrows it.
- `## Planning engine review notes` fired (this slice edits `planning/rapid.ts`): not re-triaged
  here beyond what O10 touches.
- `## Main's suite runs near the 1 s limit` waiting: runner tests use a stub command, never a real
  suite.

## Phase 1: spike, the hub runs a command in a workspace

Exit questions, answered in `.claude/plans/execution-slice-1-spike.md` with the commands run:

1. Can the server process spawn bwrap with `sandboxArgs`' recipe (fresh home and tmp, project bound,
   no hub environment) and a shell command, and read its exit code, a capped output tail and its
   duration, killing it on a timeout?
2. Does a project's own test command run in that sandbox: a fixture project with `bun test` passing
   and one failing; a project bound read-only vs read-write (do tests need to write)?
3. What can the sandboxed command see: environment variables (none of the hub's secrets), the
   network (shared, as agents), files outside the project.
4. Can the run name the tree it checked (for example `git stash create` or `git write-tree` with a
   temporary index, without touching the worker's index), so a result is tied to a tree?

Predicted answer: yes to 1 and 4; tests need a writable bind (caches); env is clean by construction.
Time box: one executor run. Fallback if bwrap can't be driven from the server: the check runs as a
locked-down agent turn whose only tool is a hub `run_check` call, and proof stays the hub's exit
code. Spike code is a throwaway script under the scratchpad, deleted after.

Exit: the findings file committed, carrying `Plan-Phase: execution-slice-1#1`.
