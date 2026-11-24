# Artifact viewer: versions as tabs or side by side (card #693)

Mockup: `docs/mockups/artifact-tabs.html`. It extends the #666 viewer (`artifacts.html`), so it follows the hub's record (`docs/design/ui-standards.md`) and the #666 notes. No direction sketches: Chief chose the direction (tabs by default, a Side by side toggle, no canvas).

The three frames are the **real** Pause-all pages from artifact `bf15e7c0-c767-4dbf-af7c-c9d54ef38ccc` (card #265). Each renders in an iframe with `sandbox="allow-scripts"` through `srcdoc`, as the hub does. The hub chrome (agents, times, messages, the two marks) is **sample** data.

## Open a state

| Address                     | Shows                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------- |
| `artifact-tabs.html`        | Tabs view, version A selected (default)                                                            |
| `?tab=1` / `?tab=2`         | Tabs view on B or C                                                                                |
| `?view=side`                | Side by side, A, B and C                                                                           |
| `?view=side&n=5`            | Side by side with 5 versions: the row scrolls sideways. D and E are copies of A and B (**sample**) |
| `?n=1`                      | A one-frame artifact: no version row at all                                                        |
| Any of these at 400 px wide | Phone                                                                                              |

The Tabs / Side by side buttons and the tabs work in the page too.

## User goal

Chief compares the versions of one artifact (A, B, C) and marks up the one he is reading. Two jobs: **read one version properly** (Tabs) and **see all of them at once** (Side by side).

## Design brief

- **Concept:** one artifact, one viewer; its versions are pages of it, picked by tab or laid out together.
- **Mode:** productive.
- **Adjectives**, each with the decision it drives:
  - _Same place_: both views share one row (tabs or the summary on the left, the view switch on the right), so switching views never moves the switch.
  - _Comparable_: every column renders at one shared scale, so A, B and C are the same size on screen.
- **Colour and type:** unchanged from #666 (Arc Graphite, the pink markup pen, Geist and Geist Mono). The selected tab and the active column use the hub's cyan selection cue. The per-version mark count uses the pen pink, because it counts marks.
- **Default look avoided:** browser-style boxed tabs with close buttons. These are underline tabs, as in the chat panel's Chat | Marks.
- **Ownable element:** the #666 numbered pink pen, now counted per version on each tab and each column header.

## Layout (top to bottom, left column)

| Bar                   | Height   | Holds                                                                                    |
| --------------------- | -------- | ---------------------------------------------------------------------------------------- |
| Top nav               | 48 px    | as #666                                                                                  |
| Viewer header         | 48 px    | back to Artifacts, title, HTML, project, `v1 · latest`, made by, Sandboxed               |
| Mark toolbar          | 44 px    | Interact (V), Circle (O), Arrow (A), Freehand (F), Comment (C); mark counts on the right |
| **Version row (new)** | 40 px    | tabs (Tabs view) or a one-line summary (Side by side); the view switch at the right end  |
| Viewer                | the rest | fixed height; pages scroll inside their iframes                                          |

The chat panel stays on the right at 400 px, as #666. The composer's strip groups unsent marks by version (`A ①  B ②`).

## Tabs view (default)

- One underline tab per frame. The selected tab has a cyan 2 px underline and the viewer's background, so it joins the page below.
- **Shared label prefix shown once.** When every label starts with the same words up to " — " (here "Pause all — "), the row shows those words once as a dim lead, and each tab shows the rest. Each tab's tooltip holds the full label. Without this the three labels truncate at 1440 px and lose the part that tells them apart.
- A label that starts with a letter and a colon ("A: …") shows the letter in mono, so the versions scan as A, B, C.
- A version with marks shows a pink count on its tab (`1`). Marks belong to one version; the overlay shows only the selected version's marks.
- The selected version fills the viewer at the viewer's width, and its page scrolls inside the iframe, as in #666.
- Many versions: the tab row scrolls sideways inside its own strip (as the #666 project chips).
- Keyboard: the tabs are a `tablist`; Left and Right move between tabs.

## Side by side view

- One column per version, equal widths, with the label (prefix stripped, as on the tabs), the mark count and the zoom (`23%`) in a 32 px header above each.
- **Each page renders at the widest frame's width (here 1440 px) and is scaled down to its column.** All columns share one scale, so the versions compare like for like. Without scaling, a 320 px column would show only the top-left corner of a 1440 px page.
- Each column is a fixed-height iframe that scrolls on its own. Interact clicks and the pen tools work in every column; marks scale with the page and their strokes keep their width.
- **Past what fits:** columns keep a **minimum width of 320 px** and the row scrolls sideways (your lean). With the chat panel open, three columns fit at 1440 px; four or more scroll, and the row summary says "scroll sideways for the rest". A partly cut column at the right edge shows there is more.
- **Active column:** a click on a column header marks it active (cyan top edge). Switching back to Tabs opens that version.
- The view switch is a two-button segmented control, "Tabs" and "Side by side", each with an icon and text.

## States

| State                                | Drawn                                                                 |
| ------------------------------------ | --------------------------------------------------------------------- |
| Default, selected tab, active column | yes                                                                   |
| Hover (tab, switch)                  | in CSS                                                                |
| Focus                                | the house 2 px cyan ring on tabs, the switch and column headers       |
| One frame                            | yes (`?n=1`): no version row and no switch, the #666 viewer unchanged |
| Five frames                          | yes (`?view=side&n=5`)                                                |
| Loading, not found, empty            | n/a: unchanged from #666                                              |
| Disabled                             | n/a: nothing here disables                                            |

## Phone (400 px)

- The version row stays as scrolling tabs. **Side by side is hidden on phone:** one column per 400 px screen is the Tabs view.
- The toolbar is icon-only 40 × 40 px buttons, and the chat collapses into a 48 px bottom bar, both as #666.

## Motion

None. Switching tabs or views is instant: it happens many times a session, and a transition would only delay it.

## Assumptions (decided here; say if wrong)

- **One shared scale in side by side**, taken from the widest frame's width. The frames' own widths (959, 1323, 1440) were set for the old canvas; per-column scales would make A look bigger than C.
- **Tabs keep the page at the viewer's width**, as #666; the page scrolls inside, sideways too when it is wider.
- **The view choice is remembered per artifact**; a new artifact opens in Tabs.
- **The chat panel stays open in side by side**, as the brief's base.

## Open question for Chief

At 1440 px with the chat open, each column is about 330 px, so the pages show at **23%**: the layouts compare well, but small text cannot be read. If that is too small, the cheap lever is to collapse the chat panel while in side by side; the columns then grow to about 470 px (about 33%).
