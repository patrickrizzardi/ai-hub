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

## Phase 2: checks the worker can't touch, run by the hub, gating done

Built on the spike (`.claude/plans/execution-slice-1-spike.md`). Decided: a high-risk card is one
that carries out a plan's hard-to-undo item (R5); the leader can flip it; cards made outside a plan
start low.

1. **Migration 66** (+ step file): `taskChecks` (id, userId, taskId, kind `command` | `human`, `run`
   for a command or `what` for a human look, setBy actor, version, timestamps), `checkRuns` (id,
   userId, taskId, tree, status `running` | `pass` | `fail` | `error`, per-check results JSONB with
   exit code, signal, timed out, duration and a merged output tail capped at 4000 chars, startedAt,
   finishedAt), and `tasks.highRisk` BOOLEAN NOT NULL DEFAULT false with `highRiskReason`. Composite
   user keys like the board tables. Additive only.
2. **Planner writes them.** O10 takes typed checks: `{"command": "..."}` or `{"human": "..."}` (a
   plain string still reads as a command). O9 lets a card name the R5 item it carries out
   (`hardToUndo: <R5 item index>`), which sets `highRisk` with the item as reason; the check refuses
   an index R5 doesn't have. Commit writes `taskChecks` rows; the card's `exitTest` becomes
   hub-written text rendered from its checks, and the checks block leaves `notes`. Question and tool
   text say all of it.
3. **Nobody but the leader changes them.** The assignee can't edit a card's checks, its `exitTest`
   once it has checks, or `highRisk`; a lead of the assignee (or the owner over REST) can, through
   `update_task` / `PATCH /tasks/:id` fields `checks` and `highRisk`, each change a history line.
   Refusals and tool descriptions say who may.
4. **The runner** (`server/modules/checks/`): the agent sandbox recipe shared with
   `server/modules/claude/confine.ts` (extract `sandboxArgs`, don't fork it), run as `/bin/sh -c`
   with the project bound read-only, `--unshare-net` (no network: a check is a deterministic proof,
   and this keeps the database out of reach), an allowlist environment (PATH, HOME, LANG only; a test
   asserts no hub secret reaches the command), a liveness timeout per check (a named constant, about
   10 minutes), one merged output tail, and the tree named first with a temporary `GIT_INDEX_FILE`
   (`read-tree HEAD`, `add -A`, `write-tree`). At most two runs at once across the hub (constant).
   A run left `running` by a restart is rerun on boot.
5. **Done is gated.** On a card with checks, any agent's move to `done` (from any status, by the
   assignee, a lead or a grant holder) starts a run instead: the card goes to `needsReview` with a
   hub note "acceptance checks running", the run executes every command check, and then the hub
   moves the card: all pass and no human check and not high-risk → `done` (actor hub); a command
   fails → back to `inProgress` with the failing check and its tail in the history note, waking the
   assignee's session; all commands pass but a human check exists or the card is high-risk →
   blocked on patrick through the approval flow, the reason listing the human looks and the passing
   run, and the owner's approval moves it to done. A move to done is also refused while the tree has
   changed since the passing run. The owner's own moves stay exempt (board contract: the owner may
   make any move). `read_task` and the REST task view show the checks and the latest run.
6. Board contract, tool descriptions (`move_task`, `update_task`, `read_task`, `plan_answer` O9/O10)
   and the decisions doc's Execution section updated in the same commits.

Parked, not built: a per-check network opt-in (no check needs one yet; trigger: the first planned
check that must fetch or install), and a reviewer grading the checks' strength (slice 2).

Tests (rules/testing.md): High tier for the authz and the gate (the assignee's edit to checks,
exitTest or highRisk refused; a lead's allowed; an agent's done without a pass refused on every
path, including lead and grant; the owner exempt; done refused after the tree changed). Runner:
table-driven over pass, fail, timeout, secret not visible, no network, tree named, with tiny shell
commands (each under 1 s). One integration test through the tools: plan commit → accept → move to
done → fail → fix → pass → done, and the human/high-risk branch to the owner's approval. Migration
chain test passes.

Exit: commits carrying `Plan-Phase: execution-slice-1#2`; `bun run validate`, `bun run test` and
`bun run test:migrations` pass.

## Phase 3: backbrief at accept (waits on the owner's call on the delegate-line switch)

Written once the owner answers what the delegate-line back-brief switch means at accept.
