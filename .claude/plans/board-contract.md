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

## Tables (migrations 52, 54, 62, 64, 66 and 71)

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
array, default `[]`). Migration 71 drops the plan budget columns migration 62 added.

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
- `planSessionId` (null, SET NULL; migration 66): the planning session that filed this card for the
  owner's approval. Written by the hub when it files the card, never by a request; it alone tells a
  session's own cards from others on its plan when the session is abandoned. A card written to a
  plan takes a key-share lock on the plan's row, which an abandon's FOR UPDATE waits for
- `dependencyFlag` (bool): true when a dependency fell back below the gate after this card was
  accepted; shown as a "dependency reopened" chip
- `queueWhenReady` (bool, default false, backlog cards only; migration 64): a card a committed plan
  made with dependencies, which the hub moves to queued when the last of its dependencies reaches
  the dependency gate; any status change clears it
- `version` (int, starts 1, +1 on every write), `createdAt`, `updatedAt`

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
- `agents.boardAdmin` (boolean, default false; the owner sets it, no agent can: a library change request never carries it)
- `hubSettings.taskDependencyGate` (`done` | `inReview` | `needsReview`; null means `done`)

## REST (`/api/v1`, owner)

- `GET /board?project=<id>|none` returns `{ plans, tasks, todos }`. With no param, the global
  board. `none` means only cards with no project. Each task carries `dependsOn: number[]`,
  `assignedAgent: { id, name } | null`, and `blockedByActor: { kind: 'owner' | 'agent' | 'hub',
agentId, name } | null`: who made the latest move into blocked, set only while the card is
  blocked. Cards are shown by `#id`; there is no per-project key in v1.
- `GET /board/waiting` returns `TaskView[]` for every card blocked with `blockedBy: patrick`, for
  the Inbox and its count; the `task` frames keep it live.
- `GET /tasks/:id/history` returns `TaskEvent[]`, oldest first, with the actor's name resolved.
- `POST /tasks` creates a card and returns the task.
- `PATCH /tasks/:id` takes `{ version, ...fields }`, where fields are any of title, notes,
  projectId, planId, assignedAgentId, exitTest, links, dependsOn, trigger. It returns the task.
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
  assignee, when every dependency is at or past the gate. It is atomic: the row is locked, and a
  second accept gets 409.
- **Assignee:** inProgress → needsReview | blocked | done, and blocked → inProgress when it
  blocked itself.
- **Done is finished work:** for an agent, a move to done starts from inProgress, needsReview or
  inReview, whoever the mover is, or, for a lead, from blocked when the card is blocked on its lead.
  Backlog, queued, blocked and parked cards are otherwise dropped with cancelled. The owner is
  unaffected.
- **Verified cards:** a card whose verifiers failed it three times (failedVerifications) is not sent
  back: no agent moves it from blocked to queued or inProgress. Its leader fixes it and moves it to
  done, or escalates it with move_task escalate (server/modules/board/verify.ts).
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
- **Held plans start nothing:** a card whose plan, or a plan above it, awaits the owner's approval
  or was rejected by them (`boardPlans.approval`, migration 94) moves into none of inProgress,
  needsReview, inReview and done, whoever moves it, the owner included (`server/modules/board/write.ts`
  setStatus). Its other moves are unaffected. An agent cannot change such a card's planId.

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

| tool                   | does                                                                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_board`           | Cards the caller can see, filtered by project, plan or status. The text explains each status the caller can see. Plans in the project filter, cancelled ones only counted unless named by `planId` |
| `read_task`            | One card in full: deps with their status, todos, notes, history                                                                                                                                    |
| `accept_task`          | The accept move above                                                                                                                                                                              |
| `move_task`            | `{ id, to, reason?, blockedBy? }` (patrick only for a call no plan or fact settles)                                                                                                                |
| `update_task`          | Fields (trigger included, all four kinds), plus todo add, tick and reorder                                                                                                                         |
| `create_task`          | A new card (backlog by default)                                                                                                                                                                    |
| `watch` / `unwatch`    | `{ kind: task\|plan, id }`                                                                                                                                                                         |
| `edit_plan`            | `{ planId, version, ...fields }`: the owner's PATCH fields but `status`, `intentSource` and `intentMessageId`; `paragraphs` must keep the intent paragraph unchanged                               |
| `archive_plan`         | `{ planId, reason }`: cancels the plan once every card on it is done or cancelled; the reason is appended to its command and signal paragraph (its body when it has no paragraphs)                 |
| `read_cancelled_plans` | `{ projectId? }`: the cancelled plans, newest first, up to 100, with the reason `archive_plan` recorded                                                                                            |

An agent's plan comes only from the guided planning tools (`plan_start` and the questions after
it), and the owner's plans from REST. Once made, a plan is changed by an agent only with `edit_plan`
and `archive_plan` (`server/modules/board/agentPlans.ts`), and only by its leader (the agent of the
latest planning session that made it) or an agent that leads that leader, never while a planning
session on it is open or waiting; a plan no planning session made has no leader, and only the owner
changes it. Archiving is cancelling: a cancelled plan is left out of `read_board`'s plan list and
the owner's plan lists by default. The old `create_plan` tool is retired;
a stored tool list that still names it is read without it, and a write naming it is refused with
that pointer.

Tools act as the caller (`HubContext`). A version is not required from agents, and the tool reads
the latest row inside the locked write, with one exception: `update_task` with `notes` requires the
version the agent last read, and a mismatch is refused with the current row, so neither writer
silently overwrites the other's notes.

**Assignee and dependencies.** These two fields decide who may move a card and when, so an agent
changes them only as a lead: `assignedAgentId` only when its delegate reach covers both the current
assignee (if any) and the new one, and `dependsOn` only when its delegate reach covers the card's
assignee (or it created the still-unassigned card), naming only cards it already sees. An
assignee never edits its own card's `dependsOn`. The same rules bind `create_task`. A `cardDone`
trigger set by an agent names only a card it sees; the other trigger kinds name no card.

**Board admin.** An agent with `agents.boardAdmin` on is exempt from the lead checks above: it assigns
any card to any agent (or none), edits any card and its `dependsOn`, and sees every card. It is not a
grant and gives no move power: only the assignee accepts, a card blocked on the owner still leaves
blocked only by the owner, and the plan-approval holds bind it as they bind every agent. Changing
the assignee of an inProgress card (the owner, a lead or a board admin) moves it back to queued in the
same write and tells the session that held it; the new assignee starts it with `accept_task`.

**Visibility.** With `boardScope: reach`, the caller sees cards it created, cards assigned to it, their dependencies,
cards assigned to agents in its delegate reach, and cards in statuses it holds grants on. With
`all`, or when the agent is a board admin, it sees everything.

## Watches and the end-of-task gate

- **Wake on change:** a watcher session is woken, by a message into it, on every status change of
  a watched task or of any task in a watched plan. The message names the card, its old and new
  status, the reason, and who moved it. A plan's watchers are also woken when the owner moves the
  plan itself into done or cancelled, or an agent cancels it with `archive_plan`, the message naming
  who moved it. So is the run of a planning session whose rapid commit is held on
  that plan (a finishFirst call), with a message naming the session; that hold is no watch, so the
  plan's card changes do not wake it.
- **Approval cards:** a planning session's R3 proposed intent and R5 list of hard-to-undo items are
  each filed as a card blocked on the owner, the hub writing the blocked reason from the stored
  answer (R5's names every item). The owner's answer wakes the session that filed it. R5 is the only
  place a plan's risk is approved: the cards that carry the items out need no approval of their own.
  O1's overlap calls need none; they stand as the planner's and the plan's situation records them.
  The rapid operational, strategic and experiment commits file no plan approval card: the owner
  approves the whole draft before they run (O14, S8, E8), and they write the plan approved
  (`server/modules/board/planApproval.ts` approveAtReview). Nothing answers an "Approve plan" card
  any more; the hold on a plan whose `approval` is pending or rejected stays as enforcement
  (`write.ts` holdingPlan).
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
