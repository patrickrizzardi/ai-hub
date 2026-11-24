# Agents panel: All / Running / Done filter

Mockup: `docs/mockups/agents-panel-filter.html` (card #512). Every agent name, task and time in it is **sample** data.

## User goal

Chief watches a growing dispatch tree and wants to see only what is still going (Running) or only what has stopped (Done), without losing where each row sits in the tree.

## Design brief

- **Concept:** one row of three segments under the panel's header; the tree below filters, and ancestors that don't match stay as one-line context rows.
- **Mode:** productive. This extends the session page's agent pane (`docs/design/ui-standards.md`, Workspace pages), so no direction sketches, no references and no template check.
- **Adjectives:**
  - _Quiet_: the existing unframed `SegmentedControl`; no new colour, no new component.
  - _Truthful_: a row keeps its real status mark and step line; filtering never restyles a match.
  - _Anchored_: the tree keeps its shape (ancestors and real depth stay), so a filtered row is still findable.
- **Colour and type:** Arc Graphite and Geist as they are.
- **Default look avoided:** tabs over the tree (they read as different pages, not one list filtered), and dropping ancestors (a flat list loses who dispatched whom).
- **Ownable element:** the context row: a muted, name-only line for an ancestor that only holds the tree together.

## Placement and parts

| Part        | Spec                                                                                                                                                                                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header      | `PanelHeader` unchanged: "Agents", the green "N running" badge, the warn "N waiting for an answer" badge.                                                                                                                                                                                   |
| Filter row  | New row directly under `PanelHeader`, `px-4 pb-2`, left-aligned. Not in the header's `action` slot: at the pane's narrowest desktop width (380 px) title + three segments + both badges do not fit on one line.                                                                             |
| Control     | `SegmentedControl` with `look="segments"`, **not** `framed` (the component reserves framed for view switches; this is a filter), `aria-label="Show agents"`, default `activation` (arrows move the choice). Segments: `all` "All", `running` "Running", `done` "Done".                      |
| Tips        | `tip` on Running: "Not settled yet: working, waiting for an answer or approval, pausing or paused." On Done: "No longer working: finished, failed, stopped, interrupted or stalled." Both labels can be read two ways (the record: anything that could be read two ways carries a tooltip). |
| Tree        | `AgentTree` as today, fed the filtered nodes. Matching rows render exactly as under All.                                                                                                                                                                                                    |
| Context row | `ListItem` with `dimmed`, `leading` = the row's real `AgentStatusMark`, `title` = name only (no task), no `meta`, no `trailing`. Still selectable.                                                                                                                                          |
| Empty line  | Under the root row, the pane's `Note` text style (`px-4 py-3 text-ui text-dim`), no border, no `EmptyState` (too large for a half pane).                                                                                                                                                    |
| Lower half  | Unchanged.                                                                                                                                                                                                                                                                                  |

`AgentNode` needs one flag, e.g. `context: boolean`, and `AgentTree` renders the context-row variant when it is set.

## 1. State mapping (architect's ruling, checked against `present.ts`)

| Entry                                           | `agentStatus` today        | Step line today                          | Filter       |
| ----------------------------------------------- | -------------------------- | ---------------------------------------- | ------------ |
| state running, pause none                       | running                    | ▸ tool / Thinking / Working              | **Running**  |
| state waiting (on its agents, CI)               | running                    | ▸ Waiting on N agents                    | **Running**  |
| `asking` (asked its dispatcher; state waiting)  | waiting                    | ? Asked a question…                      | **Running**  |
| `askingOwner` (asked Chief; state waiting)      | waiting                    | ? Asked you a question…                  | **Running**  |
| pause `pausing` (state running or waiting)      | running                    | as running                               | **Running**  |
| pause `paused` (state idle)                     | done or failed, by outcome | **"Done · 6m ago"** etc.                 | **Running**  |
| mode brief, idle, outcome finished              | waiting                    | ⏸ Back brief ready, waiting for approval | **Running**  |
| idle, pause none, outcome finished              | done                       | Done · 17m ago                           | **Done**     |
| idle, pause none, outcome stopped / interrupted | done                       | Stopped / Interrupted · …                | **Done**     |
| idle, pause none, outcome failed / stalled      | failed                     | Failed / Stalled…                        | **Done**     |
| idle, pause none, outcome null (never ran)      | done                       | Not run yet                              | **All only** |

As a predicate: `done = state === 'idle' && pause === 'none' && lastOutcome !== null && !(mode === 'brief' && lastOutcome === 'finished')`; `running = !done && !(state === 'idle' && pause === 'none' && lastOutcome === null)`.

- "Waiting for approval" uses the code's condition (`mode brief && idle && lastOutcome finished`), not the schema comment's wider "any idle brief session", so the filter agrees with the step line. A brief session that is idle and failed reads Failed and goes under Done.
- **Mismatch with the code:** the tree has no paused display. A paused session is idle, so `agentStatus` and `stepLine` show it as Done (green dot, dimmed, "Done · 6m ago"). Under Running it therefore shows a row that says Done (frame 2, Front End Fixer). The mockup draws it as the code draws it; no new state is added. See the report.

## 2. Ancestors that don't match

Under Running and Done, every ancestor of a matching row stays, as a context row (frame 2: Frontend Engineer; frame 3: Chief of Staff, Chief Architect, Software Architect). The root always shows: as a normal row when it matches, else as a context row. Rows that neither match nor lead to a match are hidden. Rows keep their real depth (capped at 2 as today).

Why name-only and not just `dimmed`: under Done the matching rows are already dimmed (`status === 'done'`), so a dimmed full row could not be told from a match. Dropping the task also drops the only text that would fail contrast at 0.55 opacity (dim task text = 2.62:1); the name at 0.55 is 5.5:1.

**Selection:** the filter never changes the selected agent. If the selected row is hidden, the lower half keeps showing it and the breadcrumb still names it; picking a visible row or All brings it back.

## 3. Empty results

- Running with nothing running (frame 4): root as a context row, then "Nothing is running. Choose All to see every agent."
- Done with nothing finished (frame 5): root, then "Nothing has finished yet. Choose All to see every agent."
- All is never empty (the root is always there).

## 4. Remembering the choice

Per browser in `localStorage`, one value for every session: key `agentPane.filter`, value `all` | `running` | `done`. Missing or unknown value → `all` (the default). Written on change, read on mount. Same pattern as `features/sessions/api/images.ts`.

## 5. Counts: none on the segments

- The "N running" badge counts `state !== 'idle' && !asking`, which differs from the Running filter (that adds asking, paused, back briefs awaiting approval). In the sample, the badge says 3 while Running lists 5 matches. A "Running 5" segment beside "3 running" would contradict it.
- The badge already answers "how many are working"; a second number per segment would be noise in a 13 px rail header.
- Counts that change with every update would make the segments shift width.

The badge stays as it is.

## States

| State                    | Where                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------- |
| Default (All)            | Frame 1, identical to today plus the filter row                                         |
| Running / Done chosen    | Frames 2, 3                                                                             |
| Hover (segment + tip)    | Frame 3, Done                                                                           |
| Focus                    | Frame 4, Running: the global `:focus-visible` 2 px cyan ring, 10.79:1 on the rail       |
| Active                   | The chosen segment's raised fill (`bg-hover`, fg text 14.08:1)                          |
| Empty                    | Frames 4, 5                                                                             |
| Narrow                   | Frame 6 (380 px, narrowest desktop pane), frame 7 (400 px phone, pane full width)       |
| Disabled, loading, error | n/a: the filter works on the tree already loaded; the pane renders nothing until it is. |

Keyboard: Tab reaches the chosen segment, arrows move the choice, Tab moves on to the tree list.

## Contrast (on rail #0e1013)

- Unchosen segment, dim #8b9199: 6.00:1. Chosen, fg on #1c2025: 14.08:1.
- Empty line, dim: 6.00:1.
- Context row name, fg at 0.55 opacity: 5.50:1. Its dot, ok at 0.55: 3.60:1.

## Panel width

From `SessionsPage.tsx` `columnsOf`: 540 px when the session has no project, `clamp(380px, 38%, 540px)` with one; full width below `lg`. Frames 1–5 are 540 px.

## Assumptions

- The filter row is one extra 34 px line above the tree; the tree/stream split (`SplitGrip`) is unchanged and the row sits outside it.
- The filter applies to the tree only, not the breadcrumb or the lower half.
- Sample tree: the Backend Engineers are depth 3 in the real tree and drawn at depth 2, as `treeNodes` caps it.
