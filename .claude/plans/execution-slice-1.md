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

## Phase 3: phase 2 review fixes

From the phase 2 reviews (security, code, migration, performance; findings in this phase's first
commit). Grouped by producer.

1. **Blocker, a run checks what was fixed when it started, nothing the worker can move.**
   - `projectId` is a gated field once a card has checks (lead or owner, `assertMayGate`), and any
     `projectId` the assignee isn't attached to is refused (`tasks.ts` `assertRefs`).
   - `checkRuns` records the project and the command checks (ids and versions) it ran; `settleRun`
     sends the card back to `inProgress` with a hub note when the card's current command checks
     differ from the run's (a lead edited them mid-run), and the runner uses the recorded project.
   - The run checks a frozen copy, not the live workspace: write the named tree from the scratch
     index into a scratch directory (`git checkout-index -a --prefix=`) and bind that read-only;
     drop `treeAfter`. Ignored dependency folders the checks need (`node_modules`) are bound
     read-only from the workspace, and the history note says the run used them. Untracked files
     outside the tree no longer reach the checks.
   - `core.excludesFile` is used only when the workspace's `.git/info/exclude` is a regular file
     (lstat), copied into the scratch directory first.
   - Tests (High): the worker's `projectId` edit refused on a checked card; a mid-run check edit
     sends the card back; a file changed in the workspace after the tree is named doesn't reach the
     check; an excluded hidden file doesn't reach it.
2. **Check output is untrusted text.** The failing check's output goes into notes and hub messages
   fenced and labelled as the check's output, never as the hub's words, and every untrusted field
   `sessions/hubMessage.ts` puts inside a hub block has `hub-message` tags removed (one helper, at the
   message builder). Test: output printing a closing and opening hub tag reaches a watcher inert.
3. **The board list carries run status, not output.** `TaskView.latestRun` on the list, the waiting
   read and rowUpdated frames carries id, status, tree, error, timestamps, and per check its id,
   exit code, timed out and duration; the output tail comes only from `read_task` and
   `GET /tasks/:id`. The latest-run query selects only those columns.
4. **Migration 66** (unreleased, so edit in place): index `("taskId", "id" DESC)` for the latest-run
   query; the header names what the down destroys (every check, run and high-risk flag) and that code
   older than 66 rolls back through it; the step file probes each ON DELETE (card delete cascades
   checks and runs, agent delete nulls `setByAgentId`, session delete nulls `sessionId`); wrap the
   long comment.
5. **A run never stays stuck running.** `settleRun` throwing settles the run as `error` (card to its
   lead, like an error run); the runner starts taking runs only after `rerunInterrupted` has queued
   the interrupted ones.
6. `PATCH {checks: [], exitTest}` keeps the exitTest the caller sent. A grant holder's done from
   `needsReview` writes a note, not a needsReview→needsReview move that wakes watchers.
7. **Client**: the history panel shows a same-status event as a note, not "moved it (Queued →
   Queued)" (`PanelSections.tsx`), and `WaitingBlock.tsx`'s asking session skips notes.

Parked, not fixed (one ledger entry): the owner's approval of a high-risk card doesn't re-name the
tree; the two-run cap is global with an unbounded queue and the check sandbox has no memory, PID or
disk limits (as agents' own Bash); dependents start while a needsReview card's checks run; a stale
run settles a card that left and re-entered needsReview; the 20 sequential writes in
`replaceChecks`.

Exit: commits carrying `Plan-Phase: execution-slice-1#3`; `bun run validate`, `bun run test` and
`bun run test:migrations` pass.

## Phase 3b: phase 3 review fixes

From the phase 3 reviews (security, code, migration, visual; findings in this phase's first
commit).

1. **Blocker, the hub never follows a path the worker can swap.** Producer: the hub process reads
   the worker-writable workspace by path (`git add --all` follows a symlinked parent swapped in
   mid-walk; `dependencyFolders` checks `node_modules` once and every later check's bwrap binds it by
   path, so a worker that swaps it for a symlink during check 1 mounts any hub-readable directory into
   check 2; `.git/info` as a symlink is followed). One fix at the producer: the snapshot (name the
   tree, `checkout-index` it, copy the ignored dependency folders with links preserved, read the
   exclude file) runs inside a bwrap sandbox that binds only the workspace read-only and the scratch
   directory read-write, so any link resolves inside that view. Checks then bind only the snapshot;
   nothing from the live workspace is bound into a check. Drop the `node_modules` realpath gate and the
   `O_NOFOLLOW` exclude read it replaces, and remove item 6 from the parked entry it closes. Tests
   (High): a `node_modules` swapped for a symlink after the snapshot reaches no check; a symlink inside
   the tree or dependency folder to a path outside the workspace resolves to nothing outside it; a
   `.git/info` symlink has no effect.
2. **Visual proof.** Re-shoot the waiting block for a card blocked by an agent session with a note
   after the block move (desktop and about 400 px), showing "Open the session" still linked.
3. The `move_task`, `update_task` and O10 text say a check runs on a copy of the project's files with
   no git history, so a check that runs git fails.
4. `shared/validation/Board.ts` REST header: say what is refused and when (checked cards on PATCH),
   matching `board-contract.md`.
5. Scratch copies left by a crash are swept at boot (or the snapshot lives under the workspace
   scratch root that `sweepScratch` already clears).
6. A failed result write logs the error message only, never the query parameters (output tails).
7. `hubBlock`'s tag stripping also removes an unclosed `</hub-message` / `<hub-message` fragment.

Parked, added to the existing phase 3 entry: tests for the settle-failure retry, the needsReview
note, the PATCH exitTest fix and the `started` gate; the synchronous delete of a large copy; a
planned card skipping the attachment check; checks still running after the owner detaches the agent;
multi-line check text flattened in the history line.

Exit: commits carrying `Plan-Phase: execution-slice-1#3b`; `bun run validate` and `bun run test` pass.

## Phase 4: backbrief at accept

Decided by the owner: no card requirement; a switched-on delegate line always waits for the leader,
at accept for card work and at dispatch (as today) for card-less work; lines without the switch
send the accept backbrief to the leader only when the card is high-risk or its ambiguity list is not
empty, and otherwise log it. Landscape: accept_task takes only `{id}` today; the dispatch-time back
brief is a brief-mode session (read-only until the dispatcher approves,
`server/modules/sessions/backBrief.ts`, `server/modules/claude/modeHook.ts`).

1. **accept_task carries the backbrief.** Required fields: `confirmation` (the task and its end
   state in the worker's words), `backbrief` (how it will do the work), `ambiguities` (a list,
   empty allowed but the field required). Caps named in the description. Stored as the card's latest
   backbrief (migration 68: `tasks.backbrief` JSONB nullable, with who and when; step file) and
   written into the history as a note.
2. **Who the leader is.** The dispatching session's agent when it leads the assignee, else the
   assignee's nearest lead (`leadsOf` order), else the owner. The switch read is the delegate line
   from that leader to the assignee (`orgLines.backBrief`).
3. **The gate.** The accept waits for the leader when the switch is on, the card is `highRisk`, or
   `ambiguities` is not empty. Waiting: the card goes to blocked on that lead (hub-written reason
   holding the confirmation, backbrief and ambiguities, which no agent can edit), or on patrick
   through the approval flow when no lead exists; the lead is woken as planning confirmation cards
   wake one (`server/modules/planning/wake.ts`). The leader's move to inProgress approves: the card
   is the worker's, `acceptedSessionId` set, the worker woken with any note the leader gave
   (answers to the ambiguities). Any other move rejects: the card returns to queued with the
   leader's reason and the worker is woken to brief again. The worker's own moves never decide it.
   Otherwise the accept proceeds as today and the backbrief is only logged.
4. **Dispatch for card work.** `dispatch_agent` takes an optional `taskId` naming a queued card
   assigned to the dispatched agent; with it, a switched-on line does not start a brief-mode
   session (the accept carries the gate); without it, dispatch behaves exactly as today. Refused if
   the card isn't queued or isn't assigned to that agent.
5. Descriptions (`accept_task`, `dispatch_agent`, `read_task` showing the latest backbrief),
   `board-contract.md` and the decisions doc's Execution section updated in the same commits.

Tests (rules/testing.md): High tier for the gate's decision table (switch on/off x highRisk x
ambiguities empty or not) and for who decides (the worker's own move and a non-lead grant holder
decide nothing; the lead's and the owner's do). Medium: one integration test through the tools,
accept with ambiguities → lead woken → lead answers → worker woken holding the card; and dispatch
with `taskId` on a switched line skips brief mode. Migration chain test passes.

Exit: commits carrying `Plan-Phase: execution-slice-1#4`; `bun run validate`, `bun run test` and
`bun run test:migrations` pass.

## Phase 4b: phase 4 review fixes

1. **Blocker, the wait is enforced in code.** A waiting backbrief only blocked the card: the
   worker's session kept full tools, and a `taskId` dispatch on a switched line started in work
   mode, so "always waits for the leader" was an instruction, not a gate. The session's mode follows
   the card: a `taskId` dispatch on a switched line starts in a restricted mode that allows only
   Read, Grep, Glob, `read_task` and `accept_task` (`server/modules/claude/modeHook.ts`); an accept
   that waits puts the accepting session in that mode; the leader's approval returns it to work; a
   rejection keeps it restricted so the worker can brief again. `modeHook` reads the mode per call.
   Tests (High): a waiting worker's write tool and dispatch are refused, its `accept_task` and
   `read_task` allowed; approval restores them; a `taskId` dispatch on a switched line can't write
   before accepting.
2. **A cancel cancels.** The leader's (or owner's) move of a waiting card to cancelled cancels it
   and records the backbrief as `cancelled`; any other non-approval returns it to queued with the
   reason. The owner's Inbox Reject stays a reject to queued. Texts and the test row updated.
3. **No orphaned approval.** An approval when the card has no current holder (reassigned while
   waiting, or the worker's session gone) returns the card to queued with a hub note saying why,
   instead of inProgress with nobody on it.
4. While its backbrief waits, the assignee can't edit the card (`assertMayEdit`), so the card the
   leader approves is the card the brief described.
5. The waiting state clears whenever the card leaves blocked (`setStatus`), not only through
   `answerBrief`.
6. A lead's watch placed only to answer the backbrief ends when it answers (as planning's
   confirmation cards do), unless that lead dispatched the worker (whose default watch covers the
   card's later moves).
7. Tests: a second accept on a waiting card is refused (409); an approval is refused when a
   dependency fell below the gate while the card waited. Fix the `checks-gate.test.ts` comment.

Exit: commits carrying `Plan-Phase: execution-slice-1#4b`; `bun run validate` and `bun run test` pass.

## Phase 4c: the session's mode is derived, not written per event

Second occurrence of the class (a waiting backbrief that leaves the worker unrestricted), so this
round fixes the producer, not the path. Phase 4b wrote the mode as a side effect of each event: a
session waiting on high-risk card A accepts low-risk card B, that accept doesn't wait, and the
session gets work mode back while A still waits; approving A also unlocks a session whose card C
still waits.

1. One function decides a session's mode from state: `accept` while any card's backbrief waits
   with this session as its accepting session, or while it is a `taskId` session on a switched line
   that has not yet had an accept approved or logged; otherwise its base mode. Every backbrief event
   (accept, approval, rejection, cancel, withdrawn, no-holder) calls it after its write instead of
   writing a mode itself, through `sessions/modes.ts` `storeMode`.
2. `accept_task` is refused while the session already has a waiting backbrief (finish one wait
   before taking another card), and the refusal says which card waits.
3. Tests (High): a session waiting on high-risk A is refused accepting B; approving A while C waits
   keeps the session in `accept`; after the last wait ends the session returns to its base mode.

Exit: commits carrying `Plan-Phase: execution-slice-1#4c`; `bun run validate` and `bun run test` pass.

## Phase 5: the cut (ad hoc, owner's call)

Decided by the owner: no approvals during execution, no security hardening beyond what Claude Code
itself allows, no stop rules. Risk is approved once, at planning time. Done criteria are text on
the card that leaders and fixers verify; nothing runs them. Live hub is migrated through 65, so
migrations after 65 are unreleased and can be deleted or rewritten; the live budget columns
(migration 62) need a new migration that drops them, declaring the loss.

1. Delete acceptance checks: the runner, snapshot, sandbox extraction for checks (keep the agent
   sandbox recipe in confine.ts working), taskChecks/checkRuns, the done gate, highRisk, GET
   /tasks/:id detail only if nothing else needs it, their tests and docs. O10 asks for each card's
   done criteria as text, written to the card's exitTest.
2. Delete the backbrief at accept: its fields, gate, leader wait, accept mode, awaitsAccept, taskId
   on dispatch, tasks.backbrief. The original dispatch-time back-brief switch stays as it was before
   execution slice 1.
3. Delete stop rules and leader triggers from O12 (remove O12 if nothing is left); O1's overlap calls
   stand as the planner's and are logged in the plan, with no leader confirmation card.
4. Remove budgets from O11 and the plan body; a migration drops boardPlans.budgetMinutes and
   budgetCostUsd, declaring the loss.
5. Risk at planning time: when R5 names hard-to-undo items, the plan waits once for the owner's
   approval through the Inbox (the approval flow R3's proposed intent uses), the card naming each
   item; approved commits, rejected returns to R5 with the note.
6. Delete code left with no caller (the lead wake/start for confirmation cards, if nothing uses it).
   Keep: filed-cards record (planSessionId), abandon, create_plan's retirement, the hub-tag stripping.
7. Renumber the unreleased migrations so they run contiguously after 65; step files in step;
   `bun run test:migrations` passes. Docs and tool descriptions match what remains.

No review seats; green-check is the gate.

## Phase 5b: keep released migrations, drop forward

The live hub has already run migrations 66 through 72 (its sequelizeMeta lists each by name), so
phase 5's deletion of 66 and 68 and renumbering of 67 and 69-72 would make the live hub re-run or
miss migrations. Released migrations are history and never change.

1. Restore every migration and step file that main has (66-72) byte for byte from main; delete the
   renumbered copies and the new drop-budget migration.
2. Add one migration 73 (+ step file) that drops what phase 5 removed from the code: taskChecks,
   checkRuns, tasks.highRisk/highRiskReason and their constraint, tasks.backbrief,
   sessions.awaitsAccept, the accept session mode (rows in accept become work, then the mode check
   goes back to its pre-68 values), and boardPlans.budgetMinutes/budgetCostUsd. It declares every
   loss in its step (rowLoss and declares), and its down restores the columns and tables empty.
3. bun run test:migrations passes over the full chain 1-73; the code from phase 5 is unchanged.

Exit: commit carrying Plan-Phase: execution-slice-1#5b; bun run validate, bun run test and
bun run test:migrations pass.
