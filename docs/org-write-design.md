# write_org: agents propose org chart changes, the owner approves

An agent holding `write_org` proposes changes to the owner's org chart. Nothing changes until the
owner approves the request in the Inbox.

## What it builds on

- The chart (`server/modules/org/org.ts`) is seats, delegate lines (dispatch), consult lines
  (questions both ways) and lines from you (an owner line tells a seat it reports to you and grants
  nothing). An agent has at most one seat (a unique index), so a seat is named by its agent.
- Every line write is checked by one pure function, `lineRefusal` (`shared/utils/orgChart.ts`):
  unknown seat, self, duplicate, up the chain, loop, level. Chart writes hold a per-user chart lock.
- Lines grant hub tools by one rule, `toolsGrantedByLines` (`shared/utils/orgChart.ts`): delegate
  out gives the dispatcher tools, delegate in gives `ask_agent`, consult gives `consult_agent`.
  `grantedHubTools` (`org/reach.ts`) reads through it.
- Agent proposals go through `libraryChanges` (`library/changes.ts`, `changeKinds.ts`): `base` and
  `proposed` are stored, the owner approves in the Inbox, approval refuses while the item differs
  from `base`, and the apply runs in the approval's transaction.

## One call, one request, several edits

A `write_org` call is one request carrying an ordered list of edits, as every write tool is one
Inbox item applied whole (write_agent already bundles many field changes in one). The owner
approves or rejects the request as a whole, and an approval applies every edit in one transaction
or none. The owner has one org request at a time: a call from any agent while one is pending joins
it, its edits applying after the ones the request already holds (an edit it already holds is
skipped, and an edit the chart would refuse is refused to the agent, naming the edits the request
holds).

## The tool

`write_org { reason, edits: [...] }`, 1 to 20 edits. Every seat is named by its agent's id
(`read_agent` and `view_org` show them), a seat added earlier in the same request included. Order
matters: a seat is added before a line to it.

| Edit                 | Fields                     | Applied with                                                      |
| -------------------- | -------------------------- | ----------------------------------------------------------------- |
| `addSeat`            | agentId                    | `createSeat` (no position: the editor places it under its leader) |
| `removeSeat`         | agentId                    | `deleteSeat` (its lines and its line from you go with it)         |
| `addLine`            | from, to (agent ids), kind | `createLine` (back brief off, closing checklist on)               |
| `removeLine`         | from, to, kind             | `deleteLine`                                                      |
| `changeLineKind`     | from, to, kind, newKind    | `updateLine` (a back brief goes off with a change to consult)     |
| `addOwnerLine`       | agentId                    | `createOwnerLine`                                                 |
| `removeOwnerLine`    | agentId                    | `deleteOwnerLine`                                                 |
| `addGroup`           | name                       | `createGroup`                                                     |
| `renameGroup`        | name, newName              | `renameGroup`                                                     |
| `removeGroup`        | name                       | `deleteGroup` (its seats are left in no group)                    |
| `assignSeatsToGroup` | agentIds, group \| null    | `assignSeatsToGroup` (a seat is in at most one group; null: none) |

A group is named by its name (ignoring case, trimmed, 1 to 60 characters, unique per owner), since
an agent has no group ids; a group added earlier in the request can be assigned to. Groups are
not part of an agent's tools, lines or permissions, so `orgEffectOf` ignores them and `view_org`
does not show them. One thing a group does reach: a project linked to a group is usable by every
agent whose seat is in it (`projects/agentAccess.ts`), so `assignSeatsToGroup` changes which
projects those agents may use. A refusal for an unknown group names the groups
there are, which is how a proposing agent learns them.

A line is never moved in place: moving or redirecting one is a `removeLine` and an `addLine` in
the same request. A consult line can be named in either direction. A line's back brief and closing
checklist switches, seat positions and `maxRunning` are not editable by request; a new line takes
the defaults, and the owner sets the rest in the editor.

## Bad plans are refused at proposal

`applyChartEdits` (`shared/utils/orgEdits.ts`) walks the edits in order over the chart as it is,
denying whatever the Design page's own checks deny. That covers an agent that is not the owner's,
a seat that does not exist or already exists, and every `lineRefusal` rule (self, duplicate, up the
chain, loop, level) for a line added or changed. It also denies a line or a line from you that is
not there to remove, a second line from you, and edits that change nothing: a kind changed to
itself, or a request whose chart after is the chart now. The first refusal is the tool's error,
naming the edit and what to do, for example `Edit 2 (add a delegate line from Reviewer to
Planner): Planner already delegates to Reviewer. A line back would point up the chain.`. Nothing
reaches the Inbox.

An agent may propose lines that widen its own reach; the owner's approval and the amber
"Permissions widened" box are the gate. A line the canvas cannot route is accepted: the editor
shows it as a fault, and moving a seat fixes it.

## Approval

One transaction locks the request, takes the chart lock and re-reads the chart. **The edits are
replayed over the chart as it is now** (`shared/utils/orgEdits.ts`), so a change to seats, lines or
lines from you since the proposal does not stop the request while every edit still works. When one
no longer does, the approval is answered with the request unchanged but for a clash: it goes back to
its authors' sessions to write again and lands on the same request (see `LibraryChange.ts`); with
nobody to ask it can only be dismissed. Positions, `maxRunning` and line switches are not compared,
so dragging a seat changes nothing. Otherwise each edit is replayed through its `org.ts` write, in
that transaction, so the database's own refusals still apply. Those writes take an optional transaction,
and the line and owner-line deletes take the chart lock too. The new chart is pushed to the owner's
open clients (a `rowUpdated` of kind `orgChart`), and the proposer is told the outcome.

## What the owner sees

Worked out in the browser from `base` and `proposed` with `orgEffectOf` (`shared/utils/orgEdits.ts`),
never stored:

- **Permissions widened**, for every new "X can now dispatch Y" and "X and Y can now consult".
- The edits as sentences, in order ("Add a delegate line: Planner → Reviewer").
- What it does: who can now or no longer dispatch or consult whom; seats left with no leader;
  seats left unattached (no delegate line and no line from you, the editor's rule, now
  `unattachedIds` in `shared/utils/orgChart.ts`); hub tools each agent gains or loses through
  lines; and that running sessions lose reach at once but get new tools only when they next start.
- Seats, delegate lines, consult lines and lines from you before and after, with what goes marked
  red and what comes marked green.

The list row reads `org chart: N changes`.

## Not included

Creating agents (`write_agent`) or deleting them (`delete_agent`). Seat positions, `maxRunning`, line
switches. Hub tools other than through lines. Anything about another user's chart.

## Storage

- Migration 57: kind `org` in `libraryChanges`, always `update`
  (`libraryChanges_org_update_only`). A user has one chart, so the request's target is the chart
  named by its owner: `targetId` is the user's id, and folding and the approval's replay work as they
  do for every other kind.
- `base` is the chart's shape (`name` "Org chart", the seated agent ids, the lines by agent ids,
  the agents with a line from you, the groups with their seats' agent ids); `proposed` is the shape after plus the edits. `changedFields`
  holds one entry per edit (its kind of edit), which is what the list row counts.
