# Hand off: fresh session that carries on the work

Mockup: `docs/mockups/hand-off-button.html` (card #515). Every agent name, task, time, cost and token figure in it is **sample** data.

## User goal

Chief sees a session running out of context (or going stale) and wants a fresh session of the same agent to carry on, without re-briefing it or losing its agents, questions, cards and worktree.

## Design brief

- **Concept:** a plain "Hand off" button where Chief already acts on a session; one confirm; a live "Handing off" chip; the chat moves to the successor, and the old session points to it.
- **Mode:** productive. This extends the session page (`docs/design/ui-standards.md`, Workspace pages), so no direction sketches, no references and no template check.
- **Adjectives:**
  - _Familiar_: the existing secondary `Button size="sm"`, `InlineNotice`, `Badge`, `Tooltip`; the refusal sits where Take back's refusal sits today.
  - _Traceable_: both ends link: "Continued in →" on the old session, "Open the earlier session" on the switch notice, and the old row stays in the tree above its successor.
  - _Honest about time_: a live elapsed timer and the named operation ("writing its note"), no percentage.
- **Colour and type:** Arc Graphite and Geist as they are. Cyan only on the live chip and the one link button, as the record allows (live or clickable).
- **Default look avoided:** a modal dialog over the whole page for a two-line question, and a silent page jump with no trace of where the chat went.
- **Ownable element:** the old session's foot bar: the message box is replaced by "This session was handed off at 14:32" and one accent "Continued in →" button.

## Decisions the mockup settles

### 1. Placement

| Where | Spec |
| --- | --- |
| Chat header (`SessionHeader.tsx`) | In the right-hand tool group, after Retire and before Hand to…: `Button variant="secondary" size="sm"`, label "Hand off". Shown on every session that is not already handed off, so the hub's refusals can show (frame 5). |
| Agents panel (`AgentPane.tsx`) | In the `Breadcrumb` `action`, before "Open full ›", for the **selected** agent only. Not on tree rows: rows are listbox options, and a button inside an option breaks keyboard and screen-reader use; a hover-only button hides the action. Not when the root is selected: the root is the chat in the middle, whose header has the button. |
| Tooltip | "Start a fresh <agent> session that carries on this work from a note this one writes. Its agents, questions, cards and worktree move over, and this session is retired." It also separates Hand off from Hand to… (which gives the session to another agent). |

### 2. Confirm: yes, one popover (recommended)

A small popover anchored under the button that was pressed (header or panel), not a page modal. Title "Hand off <agent> to a fresh session?", what happens in plain words, the session's context fill (the usual reason to hand off), "This can't be undone. The transcript stays readable here.", then Cancel and **Hand off** (focus starts on Hand off; Escape or Cancel returns focus to the button).

Why confirm:
- It can't be undone: agents, cards and the worktree move, and the old session is retired. The record's rule: irreversible actions get a confirm naming the object, the consequence and the permanence, with the button labelled by the action. An undo toast is not possible.
- It sits beside Retire and Hand to…, so a misclick is plausible, and a wrong one costs the agent a minute of note writing mid-task.
- It is rare (once per long session), so the confirm will not be clicked through by habit.

Rejected: no confirm (nothing to undo with); type-to-confirm (nothing is deleted).

### 3. States

| State | Frame | What shows |
| --- | --- | --- |
| Default | 1a | Button in header and panel |
| Hover | 2a | Raised fill `#1c2025` + tooltip |
| Focus | 2c (work area), 2d (rail), 2b (on the accent button in the popover) | 2 px `#4fd1ff` ring, 1 px offset |
| Active / open | 2b | Confirm popover, button `aria-expanded` |
| Handing off (loading) | 3a, 3b | Button replaced by a `role="status"` chip: spinner, "Handing off · writing its note", elapsed `0:24`. Retire and Hand to… held (`aria-disabled`, tooltip "Wait for the hand-off to finish."). Message box held: "Handing off. Message the new session once it opens." In the panel the selected row's step line reads "⇢ Handing off · writing its note · 0:24". |
| Error | 3c | Red boxed notice "Hand-off didn't finish." + the reason, with Try again. Nothing moved; the session carries on. |
| Success (the switch) | 4a | When `replacedBySessionId` arrives, the page opens the successor (`?id=` changes). A cyan notice under its header: "Handed off. This is the new <agent> session…" with "Open the earlier session" and a dismiss button. Shown on the switch only. |
| Success (old session) | 4b | Header: Retired + "Handed off 14:32" badges, only Rename left. Foot: the "Continued in →" bar in place of the message box. |
| Panel after | 4c | Old row in the Done look with step "Handed off · continued below"; successor row right under it at the same depth, selected; moved children sit under the successor. |
| Refused | 5a–5d | Warn boxed `InlineNotice` under the chips (header) or under the figures row (panel). |
| Disabled | n/a | The button is never pre-disabled: the hub decides and its refusal shows inline (one source of truth; state can change between render and click). |
| Empty | n/a | No list or data to be empty. |

### 4. Refusal wording

| Refusal | Text |
| --- | --- |
| Retired | **Can't hand off a retired session.** Bring it back first, then hand it off. |
| Consult | **Can't hand off a consult session.** It answers one question and ends; ask a new one instead. |
| Waiting on agents | **Can't hand off while it waits on its agents.** <Agent> is waiting on N agents it dispatched. Try again once they report back. |
| Did not finish | **Hand-off didn't finish.** <Agent> ended its turn without writing its note, so nothing moved and this session carries on. (If #513 returns its own reason, it follows the bold line.) |

Each stays until the next Hand off press or leaving the session (as Take back's refusal does).

## Fit with #512

The panel is drawn with #512's All / Running / Done row in place, unchanged. Hand off lives in the lower half (breadcrumb row), so the filter row and the button never compete. Under #512's mapping: a session handing off is running → Running; the old session after the switch is idle and finished → Done; the successor → Running.

## Motion

| Animation | Trigger | What moves | Duration, easing | Frequency | Reduced motion |
| --- | --- | --- | --- | --- | --- |
| Popover open / close | Press Hand off / Cancel, Escape | Popover fades in and drops 4 px; exits by fade | 120 ms decelerating in; 80 ms accelerating out | Rare | Fade only |
| Spinner in chip | Handing off | Existing `Spinner` rotation | Existing | Rare | Static ring (existing rule) |
| Elapsed timer | Handing off | Text ticks each second | No motion | Rare | Same |
| Switch to successor | `replacedBySessionId` arrives | Nothing: the chat swaps in place (no route entrance animation, per the record's tools rule); the notice appears with a fade | 150 ms fade | Rare | Same fade |
| Successor row in the tree | Same | Row fades in | 150 ms decelerating | Rare | Fade |

## Sizes

- Header and panel button: `size="sm"`, 28 px tall on desktop (AA's 24 px met). On phone the header's buttons are 36 px tall (as drawn); the popover's buttons and the "Continued in →" button are 44 px tall, the latter full width.
- Old session foot bar: 64 px on desktop, in place of the composer; not sticky over content.
- The popover is a floating layer: the only element with a shadow.

## Contrast (computed, WCAG 2.2)

| Pair | Ratio |
| --- | --- |
| Button text `#eceef0` on `#171a1e` | 15.01:1 |
| Focus ring `#4fd1ff` on work area `#0c0d0f` / rail `#0e1013` / popover `#171a1e` | 11.01 / 10.79 / 9.89:1 |
| Popover body `#c3c8ce` on `#171a1e`; muted `#8b9199` | 10.37:1; 5.49:1 |
| Context 87% `#f5a524` on `#0e1013` | 9.34:1 |
| Chip `#4fd1ff` on acc-soft over `#0c0d0f` | 8.94:1 |
| Step line `#4fd1ff` on selected row `#1c2025` | 9.27:1 |
| Switch notice text on acc-tint; link `#4fd1ff` | 13.57:1; 8.94:1 |
| Warn notice text on warn-wash; "!" `#f5a524` | 14.98:1; 8.54:1 |
| Error notice text on crit-wash; "✕" `#f2555a` | 15.75:1; 5.43:1 |
| "Continued in →" `#04131a` on `#4fd1ff`; bar text `#c3c8ce` on `#0e1013` | 10.69:1; 11.32:1 |

The secondary button's hairline is 1.35:1, as every secondary button in the kit is; the button is identified by its label and fill, so it is not a contrast failure.

## Assumptions

- The successor keeps the old session's title; the "Handed off 14:32" badge and the switch notice tell them apart.
- The hub posts the "Chief asked this session to hand off" and "Handed off to a new session. N agents, N cards and the worktree … moved over" lines into the old transcript (drawn as hub event lines). If #513 posts nothing, those two lines drop and nothing else changes.
- The old session's **Bring back** is hidden after a hand-off: bringing it back would put a second live session beside its successor with its worktree gone.
- The panel's "Open the earlier session" and "Continued in →" are plain links to `?id=<session>`.
- The client knows the predecessor only at the moment of the switch, so the switch notice shows for that visit only; no new field is needed.

## Open for Chief

1. **Label.** "Hand off" (your word) sits next to the existing "Hand to…", which does something else. The mockup keeps "Hand off" and separates them by tooltip. Alternative: "Fresh session". Your call.
2. **Cancel while handing off.** The record's waits rule asks for a cancel on waits over 10 s; #513 as briefed has none, so none is drawn. If #513 adds one, it sits as a ghost "Cancel" after the chip.
