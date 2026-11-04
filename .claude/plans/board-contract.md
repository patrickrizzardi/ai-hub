# Task board: backend contract

The frontend chat builds against this file, and the backend implements it. The decisions it
serves are in `board-decisions.md`, and the UI is `docs/mockups/task-board.html`. A change to
anything here is agreed between the two chats first, then edited here. Conventions follow the
house patterns: valibot schemas in `shared/validation/`, raw SQL migrations, full rows back from
every write, and `rowUpdated` frames for later changes.

## Statuses

`backlog · queued · inProgress · needsReview · inReview · blocked · parked · done · cancelled`

The order of the flow, used by the dependency gate: backlog < queued < inProgress < needsReview <
inReview < done. Blocked, parked and cancelled sit outside the flow and never satisfy a
dependency.

## Tables (migrations 52, 54, 62, 64, 66, 67 and 68)

All rows are owned by `userId`, with the composite `("id","userId")` key and same-user foreign
keys, as in migration 50.

**boardPlans**: `id`, `userId`, `projectId` (null, SET NULL), `title`, `status` (one of the
statuses above), `body` (markdown, default ''), `version` (int, starts 1), `createdAt`,
`updatedAt`. Plans live in the database, never as files; the board list carries plans without
their body, and `GET /plans/:id` returns the body. Migration 62 adds the plan record's fields, each
nullable or with a constant default: `level` (`strategic` | `operational` | `tactical`, null),
`style` (null; checked in shared code), `rigor` (`standard` | `precision`, default `standard`),
`parentPlanId` and `supersedesPlanId` (null; the user's own plans, not this one, SET NULL on
delete), `paragraphs` (JSON object of the OPORD paragraphs, null; `body` is rendered from it),
`intentSource` (`quoted` | `approved`, null), `intentMessageId` (null; the stored owner message the
intent was quoted from, SET NULL when it goes), `styleFields` (JSON object, null), `measures` (JSON
array, default `[]`), `budgetMinutes` and `budgetCostUsd` (null, not negative).

**tasks**

- `id`, `userId`, `projectId` (null means no project), `planId` (null, SET NULL)
- `title`, `notes` (markdown, default '')
- `status`, `statusChangedAt`
- `assignedAgentId` (null): the Library agent, the org chart seat. Shown by name, stored by id, so
  a rename keeps the assignment.
- `acceptedSessionId` (null): the session that accepted it, cleared when the card leaves
  inProgress
- `exitTest` (text, null), `links` (text[], contract and schema paths or urls)
- `blockedBy` (`lead` | `patrick`, null unless blocked), `blockedReason` (text, null)
- `trigger` (parked only): `triggerKind` (`text` | `cardDone` | `date` | `fileChange`),
  `triggerText` (the text trigger's text, an optional note on the others), `triggerTaskId` (for
  cardDone), `triggerAt` (for date), `triggerPath` (for fileChange), `triggerSinceSha` (for
  fileChange: main's sha in the project workspace when the trigger was set; server-only, never on
  the wire), `triggerFiredAt`
- `dependencyFlag` (bool): true when a dependency fell back below the gate after this card was
  accepted; shown as a "dependency reopened" chip
- `queueWhenReady` (bool, default false, backlog cards only; migration 64): a card a committed plan
  made with dependencies, which the hub moves to queued when the last of its dependencies reaches
  the dependency gate; any status change clears it
- `highRisk` (bool, default false) and `highRiskReason` (text, null unless high-risk; migration
  66): a passing check run on a high-risk card still waits on the owner's approval. A plan's commit
  sets it on a card that carries out an R5 item; a lead of the assignee or the owner changes it
- `planSessionId` (null, SET NULL; migration 67): the planning session that filed this card as a
  confirmation for its leader. Written by the hub when it files the card, never by a request; it
  alone tells a session's own cards from others on its plan when the session is abandoned. A card
  written to a plan takes a key-share lock on the plan's row, which an abandon's FOR UPDATE waits
  for
- `backbrief` (JSON object, null; migration 68): the latest backbrief its worker accepted it with,
  written by the hub only: `confirmation`, `backbrief`, `ambiguities` (the worker's words),
  `agentId` and `sessionId` (who wrote it), `at`, `waitsOn` (`lead` | `patrick`, null when it was
  only logged), `leaderAgentId` (null for the owner), `reasons` (`line` | `highRisk` |
  `ambiguities`, why it waited) and `state` (`logged` | `waiting` | `approved` | `rejected`)
- `version` (int, starts 1, +1 on every write), `createdAt`, `updatedAt`

**taskChecks** (migration 66): `id`, `userId`, `taskId` (CASCADE), `kind` (`command` | `human`),
`run` (the command, for a command check), `what` (what the owner looks at, for a human one),
`setByKind` (`owner` | `agent` | `hub`), `setByAgentId` (null, SET NULL), `version`, `createdAt`,
`updatedAt`. In id order, the card's acceptance checks.

**checkRuns** (migration 66): `id`, `userId`, `taskId` (CASCADE), `sessionId` (the assignee's
session the card goes back to on a failure; null, SET NULL), `projectId` (the card's project when
the run started, the workspace it checks; null, SET NULL), `checks` (JSON array: the card's command
checks when the run started, each `checkId`, `version`, `run`; the run executes exactly these),
`tree` (the git tree sha of the workspace the run checked, null until named), `status`
(`running` | `pass` | `fail` | `error`), `results` (JSON array, one per command check: `checkId`,
`run`, `exitCode`, `signal`, `timedOut`, `durationMs`, `tail`, the last 4000 characters of its
merged stdout and stderr), `error` (why it could not run, for an error only), `startedAt`,
`finishedAt` (null while running).

**taskDependencies**: `taskId`, `dependsOnId`, `userId`, primary key on both ids, and a check
that they differ. The module refuses a cycle.

**taskTodos**: `id`, `taskId` (CASCADE), `userId`, `text`, `done` (bool), `position` (int),
`createdAt`, `updatedAt`.

**taskEvents** (the card history): `id`, `taskId` (CASCADE), `userId`, `fromStatus` (null on
create), `toStatus`, `actorKind` (`owner` | `agent` | `hub`), `actorAgentId` (null),
`actorSessionId` (null), `note` (null), `at`.

**taskWatches**: `id`, `userId`, `watcherSessionId` (CASCADE with the session), `targetKind`
(`task` | `plan`), `targetId`, unique on (watcher, kind, target).

**boardGrants**: `userId`, `agentId`, `status`, unique on all three. A row lets that agent move
cards out of that status even when the card is not its own (backlog triage, starting reviews,
handling parked cards).

**Columns on existing tables**

- `agents.defaultWatch` (`task` | `plan`, default `task`)
- `agents.boardScope` (`reach` | `all`, default `reach`)
- `hubSettings.taskDependencyGate` (`done` | `inReview` | `needsReview`; null means `done`)

## REST (`/api/v1`, owner)

- `GET /board?project=<id>|none` returns `{ plans, tasks, todos }`. With no param, the global board.
  `none` means only cards with no project. Each task carries `dependsOn: number[]`, `assignedAgent:
{ id, name } | null`, and `blockedByActor: { kind: 'owner' | 'agent' | 'hub',
agentId, name } | null`: who made the latest move into blocked, set only while the card is
  blocked. Each also carries `highRisk`, `highRiskReason`, `checks` (its taskChecks: `id`, `kind`,
  `run`, `what`, `setByKind`, `setByAgentId`, `version`) and `latestRun` (its latest checkRuns row,
  `id`, `status`, `tree`, `error`, `startedAt`, `finishedAt`, and `results` with only each check's
  `checkId`, `exitCode`, `timedOut` and `durationMs`; or null). The same light run rides
  `GET /board/waiting` and every `task` frame; a check's command, signal and output tail come only
  from `GET /tasks/:id` and `read_task`. Cards are shown by `#id`; there is no per-project key in v1.
- `GET /board/waiting` returns `TaskView[]` for every card blocked with `blockedBy: patrick`, for
  the Inbox and its count; the `task` frames keep it live.
- `GET /tasks/:id` returns one card as the board carries it, with `latestRun` whole (each result's
  `run`, `signal` and `tail` too) and `backbrief` (the card's column above, or null). The board list,
  the waiting read and the frames carry no backbrief; a waiting card's blocked reason holds it.
- `GET /tasks/:id/history` returns `TaskEvent[]`, oldest first, with the actor's name resolved.
- `POST /tasks` creates a card and returns the task.
- `PATCH /tasks/:id` takes `{ version, ...fields }`, where fields are any of title, notes,
  projectId, planId, assignedAgentId, exitTest, links, dependsOn, trigger, checks, highRisk,
  highRiskReason. It returns the task. `checks` is the whole list, replacing it (`[]` removes
  them), each `{ command }` or `{ human }`, up to 20 of 1 to 4000 characters; the card's `exitTest`
  becomes the hub's rendering of them (`- run: <command>` and `- look: <what>`, one a line), and an
  `exitTest` sent for a card that has checks (or gets them in the same request) is a 400; with
  `checks: []` the `exitTest` sent in the same request is the one kept. A card with checks whose
  assignee is not attached to its project (the agent's `projectIds`) is a 400, checked whenever a
  write sets its project, assignee or checks.
  `highRiskReason` goes only with `highRisk: true` (400 otherwise). Each change to checks or risk
  writes a history line that moves nothing (`fromStatus` equals `toStatus`).
  `trigger` is null (clears it) or one of `{ kind: 'text', text }`, `{ kind: 'cardDone', taskId,
text? }`, `{ kind: 'date', at, text? }` (`at` an ISO time with its zone) and
  `{ kind: 'fileChange', path, text? }` (`path` relative to the repository root: a file, a folder,
  or a glob). A fileChange trigger needs the card in a project whose workspace is ready (400
  otherwise, and when the project already has 200 cards waiting on file triggers), and a card
  holding an unfired one refuses a `projectId` change that does not also set or clear `trigger`
  (400). A date the calendar lacks (`2026-02-31T…`) is a 400. Task views carry `triggerAt` and `triggerPath`.
- `POST /tasks/:id/move` takes `{ version, to, reason?, blockedBy?, decision? }` and returns the
  task. Reason is required for blocked; `blockedBy` defaults to `lead` and is `patrick` only when
  the mover asks for it. `decision` (`approved` | `rejected`) is the owner's answer to a
  `blockedBy: patrick` card: required when such a card moves to inProgress, refused anywhere
  else, and `rejected` requires `reason` as the owner's note. The history note reads `Approved` or
  `Rejected: <note>`.
- `POST /tasks/:id/todos`, `PATCH /todos/:id`, `DELETE /todos/:id` manage the checklist and return
  the todo (the delete returns `{ id, taskId }`).
- `GET /plans/:id` returns one plan with its body. `POST /plans`, `PATCH /plans/:id`
  (`{ version, ... }`, body included) return the plan.
- `GET` and `PUT /board/grants`: the boardGrants rows. The Library editor for them waits for its
  own approved mockup after the board ships; until then no agent holds a grant.

**Errors** follow `transport/errors.ts`: 400 for invalid input, 404 for a missing card or another
user's, and 409 with `{ error, current }` for a stale version, a refused move or a dependency cycle.
`current` is the fresh row, so the client swaps it in without a refetch.

## Socket (`rowUpdated` kinds)

`task` (row as GET returns it), `taskTodo`, `taskTodoRemoved` (`{ id, taskId }`) and `boardPlan`.
Every write publishes its row, including rows a move changed as a side effect: a parked card
whose trigger fired, or a dependent card flagged.

## Moves

The owner may make any move, except that the dependency gate binds every move into inProgress,
the owner's included; the owner clears it by editing `dependsOn`. Otherwise, a move is allowed when
one of these holds:

- **Accept:** queued → inProgress, through `accept_task` only, by a session whose agent is the
  assignee, when every dependency is at or past the gate, carrying the worker's backbrief, which
  may make it wait (below). It is atomic: the row is locked, and a second accept gets 409.
- **Assignee:** inProgress → needsReview | blocked | done, and blocked → inProgress when it
  blocked itself.
- **Done is finished work:** for an agent, a move to done starts from inProgress, needsReview or
  inReview, whoever the mover is. Backlog, queued, blocked and parked cards are dropped with
  cancelled. The owner is unaffected.
- **Lead:** an agent whose delegate reach includes the assignee may move that card between any two
  statuses except accept.
- **Grant:** a boardGrants row for the card's current status allows moving it out.
- **Steps before finishing:** an agent moving a card it holds from inProgress to needsReview or done
  is refused while the card has no todo steps, unless the move carries `noSteps: <reason>`; the
  reason is the history note. The owner and the hub are not bound by it.
- **Waiting on Patrick:** a card blocked with `blockedBy: patrick` leaves blocked only by the
  owner's move; no agent rule above applies to it.
- **Start is accept only:** for every agent, queued → inProgress happens only through
  `accept_task`; a lead or grant holder cannot start work on another agent's behalf.
- **Acceptance checks gate done:** an agent's move to done of a card with checks, allowed by the
  rules above, does not reach done, whoever the agent is. The card moves to needsReview (history
  note "Acceptance checks running…") and the hub starts a run of its command checks; a move to done
  while one is running is refused (409). The owner's moves are never gated.

**Backbrief at accept**

- **What the worker gives:** `confirmation` (the task and its end state in its words, 1 to 1500
  characters), `backbrief` (how it will do the work, 1 to 3000) and `ambiguities` (up to 10 of 1 to
  500 each; required, empty allowed). Stored on the card (`backbrief`) and in the history line of
  the move the accept makes.
- **The leader:** the agent of the session that dispatched the worker when that agent leads it,
  else the worker's nearest lead (delegate lines into its seat, by name), else the owner.
- **The gate:** the accept waits when the delegate line from the leader to the worker has its back
  brief switch on, the card is `highRisk`, or `ambiguities` is not empty. Otherwise the card goes to
  inProgress held by the accepting session, as before. Waiting, the hub moves it queued → blocked,
  `blockedBy: lead` (the leader woken as for a planning confirmation card: its running sessions and
  the worker's dispatcher when it is the leader's, else its latest work session in the card's
  project, resumed, else a new session the hub starts there, each watching the card), or
  `blockedBy: patrick` when no seat leads the worker. The blocked reason is the hub's, holding the
  worker's words fenced and labelled as theirs; no agent edits it, and the assignee edits nothing on
  the card while it waits.
- **The wait holds in code:** while the backbrief waits, the accepting session is in `accept` mode:
  from its next tool call, mid-run included, only Read, Grep, Glob, `read_task` and `accept_task`
  run, every other tool (writes, commands, `dispatch_agent`, the other board tools) refused by the
  hub. The mode is derived, never written by an event: after every backbrief event (accept, answer,
  no-holder approval, withdrawal) the session is `accept` while any card's backbrief waits with it
  as the accepting session, or while it was dispatched for a card on a switched line and no accept
  of its has been approved or gone through without waiting (`sessions.awaitsAccept`); otherwise `work`. A
  session takes one wait at a time: its `accept_task` while a backbrief of its waits is refused
  (409), naming the card that waits.
- **The answer:** only a lead of the assignee (never the assignee, never a grant holder) or the
  owner moves a waiting card out of blocked. A move to inProgress approves (the owner's carries
  `decision: approved` on a card blocked on patrick): the card goes to inProgress held by the
  worker's session (`acceptedSessionId`), under the dependency gate, and that session is sent a
  hub message with the approval and any reason given, and its mode is derived again (work, since
  it held only this wait). When no session
  holds the card any more (reassigned while it waited, or the worker's session gone), the approval
  sends it to queued instead, with a history line saying why, and the backbrief reads `withdrawn`. A
  move to cancelled cancels the card (backbrief `cancelled`). Any other move rejects (the owner's
  `decision: rejected`, the Inbox Reject, included), needs a reason (400 without one), and sends the
  card to queued whatever status it named; the worker's session is sent the reason and accepts
  again with a new backbrief (still in accept mode when it was dispatched for a card on a switched
  line and none of its accepts has gone through). The history line reads `Backbrief approved[:
reason]`, `Backbrief cancelled[: reason]` or `Backbrief rejected: reason`. The leader's watches the
  wake placed end with the answer, except the watch of the session that dispatched the worker. A card
  that leaves blocked any other way marks its backbrief `withdrawn`.
- **Dispatch for card work:** `dispatch_agent` with `taskId` (a card the caller sees, queued and
  assigned to the agent dispatched; refused otherwise) starts no back brief session, since its
  accept carries the gate: on a line with the switch on the agent starts in `accept` mode, so it can
  only read and accept until its backbrief is approved; on any other line in work mode. `approve`
  on a send to an accept session is refused: the card's move is the answer. Without `taskId`, a
  switched line starts a read-only back brief session as before.

**Acceptance check runs**

- **What a run is fixed to:** the run records the card's project and its command checks (ids,
  versions, commands) as it starts, and uses only those. A card already in needsReview gets the
  "Acceptance checks running" line as a note, not a needsReview → needsReview move, so no watcher is
  woken by it.
- **Running:** at most two runs at once across the hub. A run first takes a snapshot of the
  workspace, inside the agents' bubblewrap sandbox with the workspace bound read-only, the run's
  scratch directory read-write, no network and a fixed environment, so the hub process reads
  nothing in the workspace by path and any link resolves inside that view. The snapshot names the
  tree (HEAD's tree plus every change on disk, untracked files included and ignored ones not,
  hashed into a scratch repository so the worker's index and `.git` are untouched;
  `.git/info/exclude` counts when it is a regular file), writes that tree's files into the scratch
  directory, the frozen copy, and copies in the workspace's own `node_modules` folders (at the root
  and one folder down, real directories, only where the tree has none), links kept as links. The
  run then runs every command check in order with `sh -c` in the same sandbox, the frozen copy
  alone bound read-only at the workspace's path (no git history, so a check that runs git fails),
  with no network, an environment of PATH, HOME and LANG only, a fresh HOME and /tmp, and a
  10-minute limit after which it is killed. Ignored files, and anything the worker changes or swaps
  after the snapshot, never reach a check. The scratch directory lives under the workspaces'
  scratch root and is removed when the run ends, or at the next start after a crash. The runner
  takes no run until the runs a restart left `running` are queued again, first.
- **Settling:** the result is recorded, and if the run is still the card's latest and the card is
  still in needsReview, the hub moves it: the card's command checks or project are no longer the
  ones the run recorded → inProgress (the run proves nothing about the current ones); every command
  passed with no human check and not high-risk → done; every command passed and a human check or
  high risk remains → blocked, `blockedBy: patrick`, the reason listing the looks and the passing
  run; a command failed → inProgress, the history note naming the failing check with its output
  tail, fenced and labelled as the check's output; the run could not run (no ready workspace, no
  readable repository), or its result could not be recorded → blocked, `blockedBy: lead`. A note
  says when the checks ran with a copy of the workspace's `node_modules`, which are not part of the
  tree.
- **Check output is untrusted:** wherever a check's output appears (a history note, a hub message,
  `read_task`) it is fenced and labelled as what the command printed, and every hub message removes
  `hub-message` tags from all it carries, so output cannot end the hub's block or open one.
- **Back to work:** a move back to inProgress hands the card to the run's session when it still
  runs the assignee (`acceptedSessionId`), and that session is sent a hub message saying what
  failed, watching the card or not, instead of its watcher line.
- **The owner's approval:** the owner approving such a blocked card (a move to inProgress with
  `decision: approved`) moves it to done instead; a rejection moves it to inProgress, handed back
  to the run's session, which is woken with the answer as for any wait on the owner.

**Side effects**

- **Dependency drop:** a dependency falling below the gate sets `dependencyFlag` on accepted
  dependents and wakes their watchers. Nothing moves.
- **Planned dependents:** a card a committed plan made with dependencies waits in the backlog with
  `queueWhenReady` set; when the last of its dependencies reaches the gate (or an edit leaves it
  waiting on nothing), the hub moves it to queued, its history line naming that dependency. Any
  status change clears the flag, so a card someone moved stays where they put it.
- **Parked trigger:** a `cardDone` trigger fires when its card reaches done (at once if it is done
  when set). A `date` trigger fires once `at` has come (at once if it is past when set). A
  `fileChange` trigger fires when a commit touching its path is on the main branch of the card's
  project workspace and was not when the trigger was set: main is the branch origin/HEAD names,
  else main, else master, else HEAD's branch; a folder path matches everything under it, and a glob
  is Bun.Glob's. The hub never fetches, so a commit on GitHub counts once it is in the workspace's
  main. Date and file triggers are found by a hub sweep every 30 seconds. Whatever the kind, the
  parked card moves to backlog with `triggerFiredAt` set, a hub history line, a `task` frame and
  its watchers woken. Parking again a card whose date or file trigger fired clears that trigger.
- **History:** every status change writes one taskEvents row; a move's reason is its note.
- **Answering a wait:** when the owner moves a `blockedBy: patrick` card out of blocked, the session
  that moved it into blocked gets it back (`acceptedSessionId`, when that session still exists
  and runs the assignee's agent and the card goes to inProgress) and is woken with the owner's
  decision as the answer ("Patrick approved #6 …", or "Patrick rejected #6 …: <note>"), whether or
  not it watches the card. Watchers are woken as usual.

## Hub tools (attach-granted: Patrick ticks them per agent in the Library)

| tool                | does                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `read_board`        | Cards the caller can see, filtered by project, plan or status. The text explains each status the caller can see.   |
| `read_task`         | One card in full: checks, risk and latest run, deps with their status, todos, notes, history                       |
| `accept_task`       | `{ id, confirmation, backbrief, ambiguities }`: the accept move above, which may wait on the leader                |
| `move_task`         | `{ id, to, reason?, blockedBy? }` (patrick only for a call no plan or fact settles); done on a carded card runs it |
| `update_task`       | Fields (trigger included, all four kinds; checks and highRisk as a lead only), plus todo add, tick and reorder     |
| `create_task`       | A new card (backlog by default)                                                                                    |
| `watch` / `unwatch` | `{ kind: task\|plan, id }`                                                                                         |

No board tool writes a plan: an agent's plan comes only from the guided planning tools (`plan_start`
and the questions after it), and the owner's plans from REST. The old `create_plan` tool is retired;
a stored tool list that still names it is read without it, and a write naming it is refused with
that pointer.

Tools act as the caller (`HubContext`). A version is not required from agents, and the tool reads
the latest row inside the locked write, with one exception: `update_task` with `notes` requires the
version the agent last read, and a mismatch is refused with the current row, so neither writer
silently overwrites the other's notes.

**Checks and risk.** A card's `checks`, `highRisk` and `highRiskReason` decide what proves it done,
so an agent changes them only as a lead of its assignee: never the assignee, the creator or a grant
holder. On a card with checks the same holds for `projectId`, the workspace its checks run in.

**Assignee and dependencies.** These two fields decide who may move a card and when, so an agent
changes them only as a lead: `assignedAgentId` only when its delegate reach covers both the current
assignee (if any) and the new one, and `dependsOn` only when its delegate reach covers the card's
assignee (or it created the still-unassigned card), naming only cards it already sees. An
assignee never edits its own card's `dependsOn`. The same rules bind `create_task`. A `cardDone`
trigger set by an agent names only a card it sees; the other trigger kinds name no card.

**Visibility.** With `boardScope: reach`, the caller sees cards it created, cards assigned to it, their dependencies,
cards assigned to agents in its delegate reach, and cards in statuses it holds grants on. With
`all`, it sees everything.

## Watches and the end-of-task gate

- **Wake on change:** a watcher session is woken, by a message into it, on every status change of
  a watched task or of any task in a watched plan. The message names the card, its old and new
  status, the reason, and who moved it. A plan's watchers are also woken when the owner moves the
  plan itself into done or cancelled. So is the run of a planning session whose rapid commit is held on
  that plan (a finishFirst call), with a message naming the session; that hold is no watch, so the
  plan's card changes do not wake it.
- **Confirmation cards:** a planning session's O1 overlap calls and O12 proposed stop rules are
  filed as a card blocked on the caller's lead, or on the owner when no seat leads the caller. For a
  lead the hub wakes one: every running session of a lead (and the run that dispatched the planner,
  when it is a lead's), else the nearest lead's latest session in the planner's project, resumed by
  the wake (held while paused), else a new session the hub starts for that lead in the project,
  opened with a message naming the card. Each watches the card. A card for the owner starts no run.
- **Default watch:** the session that dispatched a session watches each card that session holds
  (accepted and inProgress), whenever it sends that session a message through `dispatch_agent` and
  whenever that session accepts a card: the card, or its plan if the dispatcher's `defaultWatch` is
  plan and the card has one, unless it already watches either or does not see the card. It applies
  whether or not the dispatcher holds the watch tools.
- **Reports narrowed:** a dispatched session that holds an accepted card no longer wakes its
  dispatcher on every settle. Status changes do instead. A dispatch with no card keeps today's
  settle report.
- **End-of-task gate:** when a session settles still holding an inProgress card, the hub asks it
  once to set a status. If it settles again unchanged, the hub moves the card to blocked
  (`blockedBy: lead`, reason "ended without setting a status"), which wakes its watchers.

## Not in this contract

- Mechanical triggers other than `cardDone`, `date` and `fileChange`, the planning tool, flow
  templates, and board styles other than kanban.
