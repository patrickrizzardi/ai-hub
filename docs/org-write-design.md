# write_org: agents propose org chart changes, the owner approves

A design for one new hub tool. Nothing here is built yet.

## What exists today

- The chart (`server/modules/org/org.ts`) is seats, delegate lines (dispatch), consult lines
  (questions both ways) and owner lines (tell a seat it reports to you; grant nothing). An agent has
  at most one seat (a unique index), so a seat can be named by its agent.
- Every line write is checked by one pure function, `lineRefusal` (`shared/utils/orgChart.ts`):
  unknown seat, self, duplicate, up the chain, loop, level. It runs under a per-user chart lock.
- Lines grant hub tools by one rule (`grantedHubTools`, `org/reach.ts`): delegate out gives the
  dispatcher tools, delegate in gives `ask_agent`, consult gives `consult_agent`.
- Agent proposals go through `libraryChanges` (`library/changes.ts`, `changeKinds.ts`): `base` and
  `proposed` are stored, the owner approves in the Inbox, approval refuses while the item differs
  from `base`, and the apply runs in the approval's transaction.

## The decision, in short

One `write_org` call proposes **one batch**: an ordered list of chart edits. The owner approves or
rejects the batch as a whole, and an approval applies every edit in one transaction or none.

### (a) One request is one batch

Recommended. A real reorganisation is several edits that only make sense together: seat Reviewer,
draw Planner → Reviewer, turn Planner → Researcher into a consult line. One request per edit would
let the owner approve half of it and leave a chart nobody designed, and the line rules (level,
loop) often only pass in a given order. A batch is checked in order, shown as one effect, and
applied atomically.

### (b) The tool

`write_org { reason, operations: [...] }`, at most **20 operations**. Every seat is named by its
agent's id (`read_agent` and `view_org` show them). A seat added earlier in the same batch is named
the same way, so no temporary ids are needed. The operations:

| Operation         | Fields                     | Applied with                                                      |
| ----------------- | -------------------------- | ----------------------------------------------------------------- |
| `addSeat`         | agentId                    | `createSeat` (no position: the editor places it under its leader) |
| `removeSeat`      | agentId                    | `deleteSeat` (its lines and owner line go with it)                |
| `addLine`         | from, to (agent ids), kind | `createLine` (backBrief off, closingChecklist on)                 |
| `removeLine`      | from, to, kind             | `deleteLine`                                                      |
| `changeLineKind`  | from, to, kind, newKind    | `updateLine`                                                      |
| `addOwnerLine`    | agentId                    | `createOwnerLine`                                                 |
| `removeOwnerLine` | agentId                    | `deleteOwnerLine`                                                 |

### (c) Checks: the Design page's own

- A new pure `applyChartEdits(chart, operations)` beside `lineRefusal` walks the operations in
  order over an in-memory chart, calling `lineRefusal` for each line added or changed (its old self
  left out, as a PATCH does), and checks one seat per agent, one owner line per seat and that what
  is removed exists. It answers the chart after, or the first refusal with its operation number
  ("operation 3: Researcher already delegates down to Planner…").
- **At proposal:** the hub reads the chart, checks the agent ids are the owner's, and runs
  `applyChartEdits`. A refusal is the tool's error, and nothing reaches the Inbox.
- **At approval:** one transaction takes the chart lock, re-reads the chart, runs the stale check
  (d), then replays each operation through its `org.ts` function above, so the database's own
  refusals still apply. Those functions gain an optional `transaction` argument, as the library's
  saves did for write_role; `deleteLine` and `deleteOwnerLine`, unlocked today, take the lock.

### (d) Stale

`base` is the chart's shape when proposed: the seated agent ids, the lines as (from, to, kind) and
the owner lines. Positions, `maxRunning` and the line switches are not in it, so dragging a seat
does not make a request stale. Approval compares the chart now with `base`. **Any difference makes
the whole request stale: approving is off and it can only be rejected**, the same rule as every
other kind. A partly applicable batch is never applied in part: the effect the owner read would no
longer be true.

### (e) Replacement

One pending org request per agent. A newer `write_org` from the same agent replaces its older
pending one, using the existing replacement path and keyed on kind alone, since a chart has no item
id. Requests from other agents stay separate, and approving one makes the others stale.

### (f) What the owner sees before approving

Worked out when the request is read, from the before and after charts, and never stored:
**Permissions widened** (the amber box) for every new "X can now dispatch Y"; the operations as
sentences in order ("Add a delegate line: Planner → Reviewer"); the effects (who can now or no
longer dispatch or consult whom, seats left with no leader or unattached by the editor's own rule,
hub tools each agent gains or loses); before and after lists of seats and lines, what goes red and
what comes green; and a note that running sessions lose reach at once but get new tools only when
they next start.

This needs a pure `lineGrants(chart, seat)` holding today's grant rule, which `grantedHubTools`
then reads through, so the summary and the real grant cannot disagree; the editor's `unattachedIds`
moves into `shared/utils/orgChart.ts` for the same reason.

### (g) Not included

Creating agents (`write_agent`) or deleting them (`delete_agent`). Seat positions, `maxRunning`, and
a line's back brief and closing checklist switches. Hub tools other than through lines. Nothing
about another user's chart.

### (h) Storage and migration

- One migration (the next free number): kind `org`, always `update` with `targetId` null. The
  target check is widened to let an org update have no target but still need a `base`, and an
  `org_update_only` check matches write_project's.
- `base` is the chart shape before; `proposed` is the operations plus the shape after. The entry
  reads "Org chart", and `changedFields` names the parts that differ.
- Approval pushes the new chart to the owner's open clients. Nothing changed the chart behind a
  client's back before, so there is no chart push yet; an open Org page would show the old chart.

### Risks and open choices, each with a recommendation

- **An agent widening its own reach** (lines out of its own seat). Allow it: the approval and the
  amber box are the gate, as for `tools` on write_agent. The alternative limits a proposer to seats
  below its own.
- **Routing on the canvas.** The editor refuses a line it cannot route ("No clear path"); the
  server knows nothing of routing, so an approved batch can add one the canvas shows as a fault.
  Accept: rare, and moving a seat fixes it.
- **Strict stale makes requests stale often on a busy chart.** Keep strict: the owner is the one
  editing, and a stale request costs one reject. The alternative, checking only what each
  operation touches, would apply a batch whose effects were read against another chart.
- **Line switches and `maxRunning` left out.** Keep them out for now: a new line takes the
  defaults, and the owner sets switches and caps in the editor. They can be added as more
  operations later.
- **20 operations per request.** Enough for a team reshuffle, small enough to read on a phone.

## Build size

About three executor rounds plus review fixes: (1) the pure `applyChartEdits` and `lineGrants`,
the shared `unattachedIds` and the transaction argument on the `org.ts` writes, with table tests;
(2) the migration, the org kind, the tool and its registration, the chart push and server tests;
(3) the Inbox card ported from the mockup, with screenshots.
