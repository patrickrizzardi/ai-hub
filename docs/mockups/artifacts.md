# Artifacts: mockup notes

Mockup: `docs/mockups/artifacts.html` (card #666). Pick a state from the strip at the top; the Width buttons switch to 400 px, and the Phone buttons open or close the chat sheet. A state also opens from the address, e.g. `artifacts.html?s=vtyping&w=phone`. Every agent, project, artifact, time, comment and price in it is **sample** data.

## User goal

Chief wants to review what an agent made the way he would review a printed proof: circle things, point at them, say what is wrong, and keep talking to the agent while he does it. The agent must see each mark with its comment, the version it was made on and the element it points at. Any chat can open an artifact from a link.

Tasks, in order of frequency:

1. Open the artifact an agent just made (from the link card in chat or the Artifacts page).
2. Mark it up and send the marks with a message to the agent.
3. Watch the agent push the next version, live, without losing his earlier marks.
4. Find an older artifact, filtered by project.

## Design brief

- **Concept:** a proof sheet on the hub's desk: the artifact is the proof, the marks are a pen that belongs to Chief, and the chat beside it is the conversation about the proof.
- **Mode:** productive. It extends the hub's design record (`docs/design/ui-standards.md`), so no direction sketches (also the brief's call).
- **Adjectives**, each with the decision it drives:
  - _Traceable_: every mark has one number, shown in the same badge on the artifact, in the Marks list, in the composer strip and under the sent message.
  - _Unmistakable_: the marks use a hue the hub never uses, so a mark never reads as part of the artifact or as a hub status.
  - _Versioned_: a mark keeps the version it was made on; marks from earlier versions are drawn dashed, at half strength, tagged "v2".
- **Colour:** Arc Graphite as it is, plus one new token family, the **markup pen**: `--mark #ff5cc8`, `--mark-soft`, `--mark-edge`, `--on-mark #1a0614`, `--halo rgba(10 11 13 / .85)`.
  - Why a new hue: marks sit on arbitrary agent-made pages, often hub mockups that already use cyan, amber, red and green. Each of those means something in the hub (live, needs you, error, success). A mark in any of them would be misread.
  - Every pen stroke is drawn over a 6 px dark halo, so it holds 3:1 or more on white pages and on the hub's dark ones. Badge text `#1a0614` on `#ff5cc8` is about 6.2:1.
  - "Not sent" text is `#ff5cc8` on the rail (`#0e1013`): about 6.9:1. Cyan stays for the live cue, selection and links, as the record says.
- **Type:** Geist, with Geist Mono for versions, mark numbers, selectors and times. These are the house faces. The scale is 12 / 13 / 13.5 / 14 / 16 px, as in the sibling mockups.
- **Default look avoided:** a Figma-style comment layer (floating avatar bubbles, a separate comments sidebar that is not the chat). Here the marks feed the chat you are already in.
- **Ownable element:** the **numbered pink pen**. One numbered badge links the mark on the page, its row in the list, and its chip in "3 marks will be attached".

### References (outside the product's domain)

1. **Proofreader's marks** (BS 5261 / Chicago): a mark in the text plus a note in the margin, tied together. This gave the mark + comment pairing and the numbered badge.
2. **Architectural revision clouds with delta triangles**: a change is clouded and tagged with its revision number. This gave the "v2" tag on marks from earlier versions.
3. **Air-traffic flight-progress strips**: a strip moves from pending to cleared, and nothing is lost on the way. This gave "Not sent" → "Sent 14:12" on each mark, with the sent marks kept.

### Layout against the category template

Without colour and type, the viewer is the standard "document + comments rail" review template, and it **matches on purpose**, because that pattern is familiar. It **differs** in two places:

- The rail is the **chat**, with marks as a second tab. A comment does not go to a separate thread; it waits in the composer and goes with the next message.
- The rail is bound to a **session you pick**, not to the document.

The Artifacts page is the hub's standard sortable table (as in Usage and Notes), and it matches on purpose.

## Screens and what they decide

### 1. Artifacts page (top-bar section "Artifacts", after Notes)

- **Top bar, not a sidebar:** the hub has no sidebar; its sections live in the top bar (`client/src/app/TopBar.tsx`). The brief's "sidebar entry" is drawn as a top-bar section, with a new `art` icon.
- **Header:** title with count, a one-line lede naming `artifact_create`, and a search box (title and agent). There is no "New" button, since agents make artifacts.
- **Project filter:** chips: All, No project, then each project, each with a count. Chips are single-select. They scroll sideways in their own row when there are many projects.
- **Table columns:** Title (one line, full title in the tooltip), Kind (HTML or Markdown chip, icon plus text), Project ("No project" dimmed), Made by (agent), Version (`v3`, right-aligned), Updated (relative under a day, then a date).
  - Every column sorts (house rule). The default is Updated, newest first.
  - A click anywhere on a row opens the viewer.
- **States:**
  - Loading: the chips are disabled with no counts, a "Loading artifacts…" line, and skeleton rows. Skeletons keep the layout from jumping; that is the only reason for them. "No artifacts" never shows while loading.
  - Load failed: plain words, the HTTP code, "Nothing is lost", and Try again. The top bar stays.
  - No artifacts yet (first use): says what would appear and how one is made, with "Open a chat" as the one next action (ghost button).
  - Filter has none: "No artifacts in marketing-site", how many are elsewhere, and "Show all projects".
- **Phone:** the table becomes two-line rows (title up to two lines, then kind, project, agent, version, time). The search goes full width under the title.

### 2. Artifact viewer (`/artifacts/:id`)

**Header** (48 px, rail colour): back to Artifacts, the title, kind and project chips, the **version chip** (`v3 · latest`), "Made by UI/UX Designer · updated 14:27", and **Sandboxed** with a lock. Its tooltip says the page's scripts cannot read the hub's cookies or call its API. Sandboxed is shown for HTML only.

**Version and live update:**

- When the agent calls `artifact_update`, the viewer reloads the frame. The version chip turns cyan (`v4 · latest`), and "Updated live · just now" appears beside it with a dot that pulses 4 times, then stops.
- After about 10 s the cue fades back to plain text. The version chip keeps the new number, so nothing depends on catching the cue.
- The agent's own chat message about the update appears in the panel, as usual.
- There is no version picker. Browsing old versions is not in the ask (parked below).

**Markup toolbar** (above the artifact): a segmented control with Select (V), Circle (O), Arrow (A), Freehand (F) and Comment (C), each with an icon, a text label and its key. Then:

- "Earlier marks: Dimmed | Hidden", with the count of marks from earlier versions. Default: Dimmed.
- "6 marks · 3 not sent".

**The artifact:**

- HTML renders in a sandboxed iframe (`sandbox="allow-scripts"`, no `allow-same-origin`), at the width of the main area. The mockup draws it as a 900 px page.
- Markdown renders in the hub's own markdown renderer, in a 760 px reading column on the hub's dark surface, as the chat does. The markup tools work the same on it.

**Marks overlay:**

- An SVG overlay sits over the artifact. With Select active it lets clicks through to the page; with a pen tool it captures the pointer (crosshair cursor).
- Pen: 2.5 px `--mark` over a 6 px halo. The number badge (21 px circle) sits at the shape's top-right: on a circle at its rim, at an arrow's tail, at a freehand stroke's end. A comment pin is a teardrop with the badge as its head.
- Selected mark (from the list or a badge click): thicker stroke, a ring around the badge, and its list row highlighted.
- Marks from an earlier version: dashed and at 50% opacity, with a dark tag such as "v2" beside the badge. "Hidden" removes them from the overlay; they stay in the list.
- **Anchoring (for the builder):** store each mark against the element under it (the selector and its offset within that element's box, as fractions). Also store the page coordinates. Redraw it from the element when the frame's layout changes (resize, phone width). Fall back to the coordinates when the selector no longer matches. The mockup draws marks this way, so they follow the artifact's own phone layout.

**Commenting on a just-drawn mark** (state "Commenting a new mark"):

- Releasing the pointer opens a popover beside the shape: "New circle · on v3", a text area with the cursor in it, "Points at" with the selector and the trimmed text snippet the iframe reported, then Discard and **Save mark** (Ctrl+Enter).
- The shape is dotted until saved.
- A mark cannot exist without a comment. Escape, a click outside, or Save on an empty box discards the shape.
- On phone the popover docks above the chat bar, full width, and the canvas gets room below so the mark stays visible.

**Right panel** (400 px, rail colour):

- **Chat with** [session picker]. The default is the newest session of the maker's hand-off chain, tagged "Made this". When that session is retired, Chief's next message in the chat starts a fresh session of the same agent in the artifact's project, primed with the artifact and his unsent marks, and the artifact keeps chatting with it.
  - The picker is a listbox with search, grouped "Made this artifact" then "Recent sessions". Each row shows agent, session title, project, last activity and state ("Working" in cyan, "Idle").
  - Its footnote: unsent marks go with the next message to whichever session is picked.
- **Tabs:** Chat | Marks `6` `3 not sent`.
- **Chat tab:** the session's transcript in the house chat style (your messages in the cyan bubble, the agent's unboxed under its name). A message you sent with marks shows "2 marks attached" with the marks' outlined badges under the bubble; a click on one selects it.
- **Composer:**
  - Above the text box is a pink strip, "**3 marks will be attached**", with the unsent marks' badges. A click on a badge selects that mark and opens the Marks tab. In the live state, the strip adds "made on v3".
  - Ctrl+Enter sends (house rule), and so does the Send button. Sending attaches every unsent mark as structured text and flips each to "Sent 14:31".
  - With no unsent marks the strip is gone.
- **Marks tab:** grouped "On v3 · this version", then "Earlier versions · pinned where they were made". Each row shows:
  - the badge and the comment;
  - the version pill (amber outline when earlier), the state as text with an icon ("✓ Sent 14:12" green, "○ Not sent" pink), and the tool;
  - the selector (mono) and the snippet in quotes.

  A click selects the mark on the artifact.

- **States:** Loading (a header skeleton, then "Loading “title”…" in the main area and "Loading the chat…" in the panel, named by what loads). Not found ("This artifact does not exist", the id, and Back to Artifacts; the top bar stays).

**Phone (400 px):**

- The header shrinks to back, title and version. The toolbar is the same five tools as 40 px icon buttons, each with its name as an accessible label and tooltip. The Earlier marks switch and the counts are left out on phone: earlier marks stay Dimmed, and the Marks tab in the sheet shows each mark's state.
- The chat collapses into a bar at the bottom: "Chat with UI/UX Designer · ③ to attach". Tapping it opens a **sheet** at 78% height with the picker, tabs, transcript and composer, over a scrim. The close button and a tap on the scrim close it.
- Marking on phone is basic: one finger draws with a pen tool, two fingers scroll. Freehand is rough by nature.

### 3. Artifact link card in chat

- A message containing an artifact link (`/artifacts/<id>`) keeps the link as text. The card appears under it, inside the same message: a kind icon, the title, "HTML · v3 · tidewater", and "Open ›" (cyan, since it is clickable). The whole card opens the viewer.
- The card shows the artifact's **latest** version, because a link points to the artifact, not to one version.
- When an agent reads an artifact with `artifact_read`, its tool row reads "Read artifact “title” (v3, 6 marks, 3 not sent)". This is the house's collapsed tool row, drawn for context only.
- **Unknown id:** a dimmed card, "Artifact not found · No artifact has id a_9f2c", with no Open action.
- The same card appears in the viewer's own chat panel, in quick chat and in the Sessions chat.

## Assumptions (decided here; say if wrong)

- **Top bar, not sidebar** (see screen 1).
- **Chat and Marks share one panel as tabs**, not three columns. A third column would squeeze the artifact at 1440 px. The composer strip keeps the unsent marks visible while chatting.
- **Switching session keeps the unsent marks.** They are the artifact's, not the session's; they go with whichever session receives the next message.
- **"Earlier marks" defaults to Dimmed**, so a new version never silently hides feedback.
- **Unsent marks from an older version still attach**, labelled "made on v3", because the agent may still need them.
- **A mark that is mid-comment when a new version arrives** stays on the version it was drawn on, and its popover stays open.
- **No delete or edit of a saved mark** is drawn. The brief does not ask for it (parked).

## Open questions for Chief

None block the build. One choice is worth his look: the **pink pen** is the hub's first hue outside Arc Graphite. If he rejects it, the fallback is cyan marks, at the cost of clashing with cyan in hub mockups.

## Parked (not drawn)

- Edit or delete a saved mark; remove one mark from the next message's attachments.
- Browse earlier versions of an artifact (version picker or diff).
- Unsent-mark count on the Artifacts list rows.
- PNG snapshot with marks burned in, attaching artifacts to agents, permissions UI (out of scope per the brief).
