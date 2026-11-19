# Agent editor: Max turns

Mockup: `docs/mockups/agent-max-turns.html` (card #438). It shows three states (unset, set, invalid), each at desktop and 400 px. Every agent, role and definition in it is **sample** data.

## User goal

The owner caps how many turns one run of this agent may take before the hub stops it. He sets it once per agent, and otherwise leaves it to the hub default.

## Design brief

- **Concept:** one more plain field on the Identity tab, built like the fields already there.
- **Mode:** productive. This extends the existing agent editor (`docs/design/ui-standards.md`, Library editors), so no direction sketches, no references and no template check.
- **Adjectives:**
  - _Plain_: reuse `Field` and `TextInput`, and add no new component or colour.
  - _Explicit_: the default (50) and the range (1–200) are always on screen, never only in a tooltip or placeholder.
- **Colour and type:** Arc Graphite and Geist as they are. The value is set in Geist Mono, because the record sets numbers in mono.
- **Default look avoided:** a number spinner (`type="number"` with arrows), or a slider. Both hide the empty "use the default" state.
- **Ownable element:** none on purpose. A one-field extension should look like its neighbours.

## Placement and parts

The field sits under **Effort**, as the last field before Definition. It belongs with Default model and Effort, the other run settings.

| Part  | Spec                                                                                                                                                                                          |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Label | `Field label="Max turns"`. It does not use `optional`: that faint text is #5d636b on #0c0d0f, 3.21:1, which fails 4.5:1. The help line says empty is allowed instead.                         |
| Aside | Right of the label, `text-meta`, like Description and Roles. On a phone it wraps under the label.                                                                                             |
| Input | `TextInput` with `type="text"`, `inputMode="numeric"`, `font-mono`. It is 96 px wide on desktop; at 400 px it is 120 × 44 px with 16 px text, as in Settings' `NumberEditor`. No placeholder. |
| Unit  | "turns", dim, right of the input.                                                                                                                                                             |
| Help  | One line under the input, prose colour. It is always shown, except while the error replaces it.                                                                                               |
| Error | Under the input, `text-crit` with an alert icon, `role="alert"`, linked by `aria-describedby`. The input gets `aria-invalid`, which turns its edge red.                                       |

**Data:** an integer or null. An empty field (whitespace trimmed) sends null, which means the hub default. There is no unlimited value.

## Copy

- **Label:** `Max turns`
- **Aside:** `how many turns one run may take before the hub stops it`
- **Unit:** `turns`
- **Help:** `A whole number from 1 to 200. Empty: the hub default, 50.`
- **Error (out of range, and not a whole number):** `Enter a whole number from 1 to 200, or leave it empty for the hub default, 50.`
- **Save bar note while invalid:** `Fix Max turns to save`

One message covers both invalid cases. It says how to fix the value in either case, and it lets the shared schema own a single message, as `VerifierLensSchema` does.

## States

| State                      | What shows                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unset (default)            | An empty input, then the help line. The header reads Saved and there is no save bar.                                                                                                             |
| Set                        | The typed value. The header reads Unsaved changes, and the existing foot shows Discard and Save.                                                                                                 |
| Focus                      | The `TextInput` cyan edge, `acc-edge` on #0a0b0d = 3.00:1 (drawn in Set).                                                                                                                        |
| Invalid                    | Shown on blur. The edge is red (#f2555a on #0a0b0d = 5.83:1), the error replaces the help, and Save is held. The foot note gives the reason, with an icon. Desktop shows 250; 400 px shows 12.5. |
| Saving, saved, save failed | The existing save bar and `SaveState`. Nothing new.                                                                                                                                              |
| Hover                      | n/a: `TextInput` has no hover style.                                                                                                                                                             |
| Disabled                   | n/a: the owner can always edit it.                                                                                                                                                               |
| Loading, empty             | n/a: the editor loads the whole agent at once.                                                                                                                                                   |

**Validation:** on blur, because a number field is format-checked (Forms protocol). Once the error shows, it clears as soon as the value is valid again. Save is held while the value is invalid, the same as the Verifier lens field. Leading and trailing spaces are ignored.

## Contrast (all on work area #0c0d0f unless stated)

- Label and aside, dim #8b9199: 6.12:1
- Help, prose #c3c8ce: 11.55:1
- Error #f2555a: 5.76:1
- Value, fg #eceef0 on well #0a0b0d: 16.93:1

## Assumptions

- The field is on the Identity tab of the editor for an existing agent. The new-agent editor reuses `IdentityTab`, so it gets the field too.
- Bulk edit is not drawn, because the ask names only the Identity tab.
- "Turn" is the word the brief uses. The aside defines it, so no tooltip is needed.
