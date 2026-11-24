# Settings: context-limit refusal and Max turns

Mockup: `docs/mockups/settings-context-limit-max-turns.html` (card #460). It adds two rows to the existing Settings ledger. Nothing else on the page changes. It draws five states at desktop width and two phone frames at 400 px.

## User goal

The owner sets two hub-wide run limits once, for every agent:

- **Max turns**: the hard stop on a run that loops.
- **Refusal**: whether a worker's oversized session may be continued.

He should not have to set either per agent (Chief, 2026-11-20).

## Design brief

- **Concept:** two more ledger rows, built from the parts the page already has.
- **Mode:** productive. This extends the approved Settings ledger (`docs/mockups/settings.html`, `docs/design/ui-standards.md`), so it has no direction sketches, no references and no template check.
- **Adjectives:**
  - _Plain_: no new component, colour or type size.
  - _Explicit_: the help text says who is refused and who is not, in words, not by a term like "worker" alone.
- **Colour and type:** the tokens in `client/src/styles/index.css`, as they are. Geist, with numbers in Geist Mono.
- **Default look avoided:** a free-standing iOS-style toggle that saves the moment it is flipped. Every other row on this page saves through Edit, then Save. An instant toggle would bring in a second save model on one page (UI Forms Protocol: one save model per form).
- **Ownable element:** none on purpose. An extension should look like its neighbours. The page's ownable element stays the source ledger (Stored › Environment › Default).

## Placement

Both rows go in the **Timeouts and nudges** group. The group's order becomes:

1. Longest tool wait
2. Nudge a long run
3. Stop a stalled run
4. **Max turns** (new)
5. Nudge a large context
6. **Refuse continuing workers past the context limit** (new)

Assumption: Max turns belongs next to Stop a stalled run, because both are hard stops on a run. The refusal sits directly under Nudge a large context, as asked, because its threshold is that row's value. The group title stays as it is.

Builder: in `settingGroups`, `numbers` becomes `waitTimeoutSeconds, runNudgeSeconds, stallSeconds, maxTurns, contextNudgeTokens`, and the group gains `choices: [<refusal>]`. Choices already render after numbers, so the refusal lands last, under Nudge a large context, with no change to `SettingsPage.tsx`.

## Row 1: Max turns (number)

This is a `NumberSetting` with no Off switch: the spec does not allow 0.

| Part        | Value                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| Label       | `Max turns`                                                                                                    |
| Description | `The most turns one run may take, for every agent. A run that reaches it is stopped and fails with max_turns.` |
| Unit        | `turns`. It shows under the value in In force, like `tokens`.                                                  |
| Field label | `Stop after`                                                                                                   |
| Spec        | default 50, min 1, max 200. `zeroAllowed` false.                                                               |
| Rule line   | `Allowed 1 to 200` (from `allowedRange`)                                                                       |
| Refusal     | The hub's own text: `Must be a whole number from 1 to 200`.                                                    |

## Row 2: refusal (on or off)

This is a two-option choice row, built like `ChoiceSetting`. The editor strip holds the framed, wide `SegmentedControl` (On | Off) that number rows already use for their Off switch, in place of a Select.

| Part        | Value                                                                                                                                                                                                                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Label       | `Refuse continuing workers past the context limit`                                                                                                                                                                                                                                                                                |
| Description | `When on, a worker's session (its agent dispatches no one) that has passed the Nudge a large context size can't be continued: a dispatch to it is refused, and the dispatcher is told to start a fresh agent instead. A lead's session (its agent has delegate lines in the org chart) still continues. When off, both continue.` |
| In force    | `On` or `Off`, 15 px medium, Geist (not mono). It has no second line.                                                                                                                                                                                                                                                             |
| Default     | Off. Source line: `Built in`. When stored: `Saved here · built-in Off`.                                                                                                                                                                                                                                                           |
| Strip       | Segments `On`, `Off` (`aria-label` = the label). Change line `Off → On · stored here once saved`, or `Still in force: Off` when unchanged. Rule line `On refuses workers only; leads still continue`. Then Cancel and Save.                                                                                                       |

Assumption: the setting is a choice with the options on and off, alongside `taskDependencyGate`, so it gets the same stored, environment and default ledger as every row. The env name is for the backend to choose (suggested: `HUB_REFUSE_WORKERS_PAST_CONTEXT`). The Environment state then follows the existing pattern and is not drawn.

## States

| State                | Drawn      | Notes                                                                                                                                                                                     |
| -------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default              | 1          | Both rows built in: 50, Off. The header count becomes 11 settings.                                                                                                                        |
| Stored value         | 2          | 80 and On, with a Stored chip and Use default.                                                                                                                                            |
| Editing              | 3          | Both strips open, the header reads "2 edits not saved", and In force is unchanged.                                                                                                        |
| Invalid number error | 4          | 250 refused. The text stays, the row says Not saved, and the error sits under the field (`role="alert"`, `aria-invalid`). The on/off row has no error state, since both values are valid. |
| Saving               | 5          | Controls are `aria-disabled` at 50%, the field is read-only, and focus stays put. This is the existing `EditorStrip` behaviour.                                                           |
| Hover                | n/a        | Unchanged component styles. A static mockup cannot show it.                                                                                                                               |
| Focus                | 1, 2, 3, 5 | Edit (secondary), Use default (ghost), field, chosen segment, Save (accent). Ring: 2 px #4fd1ff, offset 1 px.                                                                             |
| Disabled             | n/a        | No control is disabled. Save stays enabled, and the hub refuses out-of-range values.                                                                                                      |
| Loading, empty       | n/a        | These are page-level, and unchanged.                                                                                                                                                      |
| Success              | n/a        | A save closes the strip and moves In force and Source, as on every row (state 2 shows the result).                                                                                        |

**Validation:** the same as every number row. The client checks only that the input is a number. The range is checked on Save, by the hub's refusal. Nothing is checked while typing.

**Motion:** none added.

## Contrast (WCAG 2.2 AA)

| Text               | Background                                 | Ratio   |
| ------------------ | ------------------------------------------ | ------- |
| Dim text #8b9199   | ledger #131619                             | 5.71:1  |
| Dim text #8b9199   | editing row #161f24 (#131619 + 5% #4fd1ff) | 5.26:1  |
| Error #f2555a      | editing row #161f24                        | 4.96:1  |
| Prose #c3c8ce      | editing row #161f24                        | 9.93:1  |
| "Editing" #4fd1ff  | editing row #161f24                        | 9.47:1  |
| Save label #04131a | accent #4fd1ff                             | 10.69:1 |
| Focus ring #4fd1ff | panel #131619                              | 10.29:1 |

## Phone (400 px)

Rows stack as built:

- Label and value on the first line, the description under them, then the source line.
- Edit, Use default, the segments, Cancel and Save are each 44 px tall.
- The field is 140 × 44 px with 16 px text.
- The refusal's long description wraps to 6 lines. Nothing is clipped, and the page does not scroll sideways.

## Sample data

The values 80, 120 and 250, and the counts "0 stored · 0 from environment · 11 default", are sample data.

## Out of this mockup

- Removing the per-agent Max turns field from the agent editor is part of the card, but it is not drawn here.
