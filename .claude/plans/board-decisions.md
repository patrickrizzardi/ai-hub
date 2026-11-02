# Task board: decisions

Ad hoc work, no op order. This file is the list of what is settled. Open items sit at the bottom.
Execution starts after the `dev` branch work is done. Two chats run it: a backend chat (this
side) and a frontend chat, messaging each other. The goal is what this file says; anything not
here is not in scope.

## Scope rules

- Security concerns that are not dire are parked or ignored, never worked in this build.
- No scope creep: a good idea outside this file is written to `parked.md`, not built.
- Backend defines the contract first (schema, REST routes, socket message, tool shapes). The
  frontend builds and mocks against it.

## The board

- One board per project, a global board across all projects, and tasks that belong to no project
  (for example a todo the chief of staff adds). The global board is the same data with no project
  filter, with a "no project" lane.
- Plans fit the board as a header or swimlane. A plan is a document that creates cards when it is
  activated.
- Plan sync is one direction: the plan holds intent, the board holds state. Status never writes
  back into a plan; the plan view reads live status off the board. A quick plan is an op
  order with one phase, or a bare task list.
- The board has one fixed status vocabulary. A view chooses which statuses to show. Different
  board styles are views over the same data, never separate data. Sprint and other styles are
  later work.

## Hierarchy

- Three kinds of item: plan, task (the card), todo (a worker's own steps).
- Plans live in the database, never as files (Patrick): a plan row holds title, optional project,
  status and a markdown body. A plan page in the hub, linked to artifacts and notes, is later work. Leads and the chief of staff create plans with a
  board tool.
- Todos hang off a task and show as a live checklist on the open card, not as a third board
  level (mockup direction A, `docs/mockups/task-board.html`).
- A worker writes its own steps on every card (Patrick, 2 Nov): moving its card out of inProgress to
  needsReview or done with no steps is refused unless it states an explicit `noSteps` reason, which
  goes into the card history. Skipping is allowed only on purpose, never by forgetting.

## Board layout (mockup direction A)

- Six grouped columns hold the nine statuses: Backlog, Queued, Doing (in progress), Review
  (needs review, in review), Held (blocked, parked), Closed (done, cancelled). Backlog and Queued
  are open columns of cards. Closed folds to counts; clicking them lists closed cards newest
  first, and a row opens the full card. On a phone the groups are a row of tabs.
- Dependencies are visible: a card shows "Blocked by" for each `depends_on` card not yet done,
  and how many cards it unlocks. A queued card with nothing in its way is marked Ready. Lines
  link each card to the cards it waits on, so a chain reads as sequential and unlinked cards as
  parallel. Selecting a card highlights its chain, and its panel lists what it waits on, what
  it unlocks, and what can run in parallel. The links come from `depends_on`; no new data.
- An open card is a side panel on desktop and a bottom sheet on a phone, the same component:
  properties, then notes, then worker steps, then card history.
- Notes are markdown, rendered on the card and edited in place by Patrick. A save is one PATCH
  that returns the full row. A save carries the version it was edited from, and the server
  refuses it when the card changed since, so an agent's write and Patrick's edit never silently
  overwrite each other.

## Statuses

backlog, queued, in progress, needs review, in review, blocked, parked, done, cancelled.

- Done is finished work. Cancelled is work we chose not to do.
- Backlog: only agents given that permission can move cards out of it, to queued or to cancelled.
- Queued: the assigned agent starts it with the accept tool, which moves it to in progress.
- Needs review and in review: the review agent assigned to those columns starts reviews.
- Blocked leaves two ways: a lead agent unblocks it, or it waits on Patrick. A waiting-on-Patrick
  card is highlighted on the board and also shows in the Inbox (Patrick, 1 Nov). The Inbox reads
  those cards live (status blocked, blockedBy patrick); nothing is added to the library changes
  table or its kinds, so the Inbox already in prod is untouched. He answers on the card or in the
  Inbox, and either sends the same move.
- Answering a waiting card works like approving an author's change in the Inbox (Patrick, 1 Nov):
  Approve sends an approval back with no text; Reject opens a box for his note, and the note goes
  back with the rejection. Either returns the card to in progress and wakes the agent that asked.
  So an agent blocking on Patrick asks for an approve-or-reject decision phrased so that Approve
  alone is a complete answer ("Order the Noctua fan, $34", not "which fan?"). In the Inbox these
  are the Approvals kind. Anything that an existing plan or fact can
  settle never goes to Patrick.
- Parked holds a trigger (text, plus a kind). The planning tool reviews parked items that fall in
  a plan's scope. A parked card whose trigger fires returns to backlog, marked fired.

## Who can do what

- Accept is by agent name (the Library agent on the org chart), never role and never session id.
  Accept is atomic: two sessions of one agent cannot both take a card.
- Who can see and move each status is a rule table (status, agent), not code.
- Default visibility follows the org chart: an agent sees its own cards, their dependencies, and
  its reports' cards; the chief of staff and Patrick see everything. A Library setting on the
  agent can override. The agent's tools state what each status it can see means.
- Every agent must set a status before it ends its task.

## Task fields

- Required: title, status. Everything else is optional.
- Optional: project, plan, assigned agent name, `depends_on`, exit test, contract and schema
  links, notes. Accept is refused while any `depends_on` card has not reached the board's
  dependency-satisfied status.
- Dependency-satisfied status is one global board setting: `done` (default), `in review`, or
  `needs review`. A card at that status or any later one in the flow counts as satisfied.
- If a dependency is bounced back below the setting, the dependent card keeps its status and is
  flagged, and its watchers are woken; nothing moves it automatically.
- The planning tool, when built, fills the fields one at a time and may skip one only on purpose.
  That forcing lives in the planning tool, not the board.

## Flow

- The board has no fixed flow. A flow is the card graph: assigned agents plus `depends_on`.
- Contract-first, then parallel front end and back end is one possible flow, not the flow. Who
  defines the schemas (a lead, a coder agent, anyone) is the user's choice per project.
- Reusable flow templates come with the planning tool.

## Watch tool

- Built in this work: it is the parked entry "Report-up noise" in `parked.md`, its trigger fired.
- An agent watches a task or a whole plan and is woken only by status changes on it. A default
  watch level (task or plan) is set on the agent in the Library and applies when it never calls
  `watch`.
- Questions and failures are a move to blocked, like any other status change.

## Parked from this build

- Server-checked mechanical parked triggers beyond "card X reached done". Dates and file changes
  wait for a trigger vocabulary.
- Planning tool and execute-plan tool. The board's fields already carry what execution needs.
- Board styles other than the kanban view.

## Org chart

- The existing org chart stays where it is. The board page carries agent filter chips, as the
  mockup shows.
