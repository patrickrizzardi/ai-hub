# Agent editor: Continue past the context limit

Mockup: `docs/mockups/agent-context-limit.html` (card #460). It shows two states (Allowed, the default, and Refused), each at desktop and 400 px. Every agent, role and definition in it is **sample** data.

## User goal

The owner decides, per agent, whether a lead may keep sending work to a session of this agent after its context has grown past the hub's context size. Leads stay Allowed so they keep a whole plan in mind. Workers are set to Refused, so a full worker session is replaced by a fresh agent.

## Design brief

- **Concept:** one more two-choice switch on the Identity tab, built like Default model and Effort.
- **Mode:** productive. This extends the existing agent editor and the Max turns field (card #438), so there are no direction sketches, no references and no template check.
- **Adjectives:**
  - _Plain_: reuse `Field`, `SegmentedControl` and the Max turns help line. No new component, token or colour.
  - _Explicit_: the help line always says what the chosen value does, so the owner never needs a tooltip.
- **Colour and type:** Arc Graphite and Geist, unchanged.
- **Default look avoided:** a checkbox or toggle switch. On/off hides which side is the default, and the editor has no toggle pattern.
- **Ownable element:** none on purpose. A one-field extension should look like its neighbours.

## Placement and parts

The field sits directly under **Max turns**, as the last field before Definition. It sits with the other run settings (Default model, Effort, Max turns).

| Part    | Spec                                                                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Label   | `Field label="Continue past the context limit"`                                                                                                                                                              |
| Aside   | Right of the label, `text-meta font-normal`, with `asideBelowOnPhone`, as Max turns does.                                                                                                                    |
| Control | `SegmentedControl` with `aria-label="Continue past the context limit"`, default look (`segments`, not `framed`, not `wide`), as Default model and Effort. Two segments: `Allowed`, `Refused`, in that order. |
| Help    | One line under the control, styled as the Max turns help: `text-label`, prose colour, `max-w-[62ch]`, linked by `aria-describedby`. Its text follows the chosen value.                                       |

**Data:** `allowed` or `refused`. Every agent starts at `allowed`, new and existing.

## Copy

- **Label:** `Continue past the context limit`
- **Aside:** `once a session passes the size in Settings › Nudge a large context`
- **Segments:** `Allowed` · `Refused`
- **Help, when Allowed:** `Allowed: a lead may keep sending work to this agent's session after it passes that size. The default; keep leads on Allowed.`
- **Help, when Refused:** `Refused: a lead's dispatch to a session past that size is refused. The lead gets the session's last checklist and dispatches a fresh agent instead.`

## States

| State                      | What shows                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Allowed (default)          | Allowed raised; Allowed help line. Header reads Saved, no save bar. Drawn on Software Architect, a lead.                                         |
| Refused                    | Refused raised; Refused help line. Header reads Unsaved changes; the existing foot shows Discard and Save. Drawn on Frontend Engineer, a worker. |
| Hover, focus               | The `SegmentedControl`'s own styles (surface-2 fill on hover, the shared focus ring). Nothing new.                                               |
| Saving, saved, save failed | The existing save bar and `SaveState`. Nothing new.                                                                                              |
| Phone (400 px)             | Aside wraps under the label. Segments are the same size as Effort's at 400 px: `SegmentedControl` unchanged, not `wide`.                         |
| Error                      | n/a: a two-way choice cannot be invalid.                                                                                                         |
| Disabled                   | n/a: the owner can always edit it.                                                                                                               |
| Loading, empty             | n/a: the editor loads the whole agent at once.                                                                                                   |

## Contrast (on work area #0c0d0f)

- Label and aside, dim #8b9199: 6.12:1
- Help, prose #c3c8ce: 11.55:1
- Unchosen segment, dim #8b9199: 6.12:1; chosen segment, fg #eceef0 on hover #1c2025: above 4.5:1, as the existing Effort control.

## Assumptions

- "The hub's context-size setting" is **Settings › Nudge a large context** (`contextNudgeTokens`), the only context size in Settings; the aside names it so the owner knows which number applies.
- When that setting is Off (0), no session ever passes it, so Refused never fires. The copy does not say this; the setting's own Off text covers it.
- The new-agent editor reuses `IdentityTab`, so it gets the field too, at Allowed.
- The field depends on #438's Max turns field for its place. If #438 does not land first, it goes under Effort instead, with no other change.
- Bulk edit is not drawn, because the ask names only the Identity tab.
