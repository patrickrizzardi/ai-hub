# Artifact boards: mockup notes

> **Changed by card #693:** an artifact is now one canvas of labelled frames. There is no Boards switch, board list or board entity, and no `artifact_board_*` tool: `artifact_create` takes the frames, `artifact_update` adds, edits and removes them, and `artifact_read` returns them with the marks grouped by frame. The canvas, frame chrome, zoom and marking design below still apply; the Boards view, the board-making tools and the "No boards yet" state do not.

Mockup: `docs/mockups/artifact-boards.html` (card #669). Pick a state from the strip at the top. The Width buttons switch to 400 px, and the Phone buttons open or close the chat sheet. A state also opens from the address, e.g. `artifact-boards.html?s=marking&w=phone`. The canvas is live: drag empty canvas to pan, Ctrl/⌘ + wheel to zoom, drag a frame's name to move it, drag a selected frame's corner to resize. Every agent, project, artifact, board, time and comment in it is **sample** data.

It extends #666 (`docs/mockups/artifacts.md`, approved). The header, markup bar, pink pen, marks, comment popover, chat panel, session picker, composer and phone sheet are #666's, unchanged unless a section below says otherwise.

## User goal

Chief wants to review a set of mockups in one place instead of opening ten artifacts one by one. He looks at them side by side, zooms into one, marks it up, and sends one message that carries the marks from every frame.

Tasks, in order of frequency:

1. Open a board an agent made (from the board link card in chat, or Artifacts › Boards).
2. Zoom between frames and mark up any of them.
3. Send one message with every frame's unsent marks.
4. Rearrange frames (drag, resize) so related screens sit together.
5. See a frame refresh when its agent pushes a new version.

## Design brief

- **Concept:** a paste-up board. Each frame is a proof pinned to it with its name tag above, and the one pen and one conversation from #666 work across all of them.
- **Mode:** productive. It extends #666 and the hub record (`docs/design/ui-standards.md`), so no direction sketches (also the brief's call) and no outside references.
- **Adjectives**, each with the decision it drives:
  - _Spatial_: frames keep the place Chief or the agent gave them; nothing reflows. Fit all and Zoom to frame are the way back from anywhere.
  - _Traceable_: a mark is always named with its frame (marks restart at 1 on each artifact), so every group of marks carries the frame's name.
- **Colour and type:** #666 as it is: Arc Graphite, cyan for selection and live, the pink pen for marks, Geist and Geist Mono. No new token.
- **Default look avoided:** a Figma clone with its own left layers panel and floating toolbars. The board is the #666 viewer with the artifact swapped for a canvas, so nothing new to learn.
- **Ownable element:** the **frame name tag**. It sits above each frame at screen size whatever the zoom, and carries kind, title, version, the cyan live cue and the pink unsent count. It is also the drag handle.

### Layout against the category template

Without colour and type, the board is the standard canvas-tool template (Figma, FigJam, Miro): an infinite canvas, frame names above frames, zoom controls at the bottom right. It **matches on purpose**, because these interactions are familiar. It **differs** in one place: the right panel is the #666 chat, not a properties or comments panel.

## Screens and what they decide

### 1. Artifacts page, Boards view (`/artifacts/boards`)

- **Artifacts | Boards switch** in the page head, beside the title, each with its count. These are **URL tabs**: Artifacts is `/artifacts`, Boards is `/artifacts/boards`. Selected: raised fill, cyan bottom edge and cyan icon (two cues). No new top-bar item.
- The lede and the search box change with the view ("Search board titles and agents").
- **Project chips** as on the Artifacts view, counting boards.
- **Table columns:** Title (one line, full title in the tooltip), Project ("No project" dimmed), Frames (right-aligned, mono; 0 dimmed), Made by, Updated (relative under a day, then a date). Every column sorts; the default is Updated, newest first. A click anywhere on a row opens the board.
- **No boards yet:** what a board is, the tools that make one (`artifact_create` with several frames), an example request, and "Open a chat" (ghost).
- Loading, load failed and "filter has none" are the Artifacts view's states with "boards" for "artifacts" (not drawn again).
- **Phone:** two-line rows (title up to two lines, then "6 frames" chip, project, agent, time).

### 2. Board (`/artifacts/boards/<id>`)

**Header** (#666's 48 px bar): back to Boards, the board title, a "6 frames" chip, the project chip, and "Made by UI/UX Designer · edited 14:27". No version chip: a board has no versions; each frame shows its own.

**Markup bar:** #666's bar as it is: Interact (V), Circle (O), Arrow (A), Freehand (F), Comment (C); Earlier marks Dimmed | Hidden; "6 marks · 4 not sent". Counts cover the whole board. The tool applies to whichever frame you draw on.

**Canvas** (fills the space left of the chat, work-area colour, no grid, as the record forbids grid backgrounds):

- **Frames** are placed at their stored x, y, width, height in board pixels, with a hairline edge. HTML runs in its sandboxed iframe at the frame's own width and height (the page lays out at that size), scaled by the zoom. Markdown renders in the hub's renderer, as in #666.
- **Name tag** above each frame, at a fixed 12 px whatever the zoom: kind icon, title (truncates to the frame's width, full title in the tooltip), version (mono), then, when they apply, the cyan "Updated live" cue (pulses 4 times, fades after about 10 s, as #666) and the pink unsent count ("2 not sent"). Under 220 px of frame width, only the icon, title and counts stay. When a frame runs off the left edge, its tag starts at the edge; a tag with less than 90 px visible hides.
- **Below 15% zoom** the tags and marks hide (they would overlap the next row); the frames stay. Zoom in or Fit all to bring them back.
- **Placeholders:** only frames that intersect the viewport run live. Any other frame is a placeholder: the surface colour with faint diagonal hatching, the kind icon, the title and "v3 · loads when on screen". A frame that comes on screen after a pan shows "v1 · loading…" until its page is ready (state "Panned: frame loading").
- **Pan:** drag the empty canvas, Space + drag anywhere, scroll or trackpad; two fingers on touch. **Zoom:** Ctrl/⌘ + wheel or pinch, around the pointer; + and − keys; 5% to 400%.
- **Select a frame:** click its name tag. Selection: a 2 px cyan outline, the tag turns cyan, four corner handles, and a cyan size readout under the frame ("1280 × 800"). Click the empty canvas or press Escape to deselect.
- **Move:** drag the name tag. **Resize:** drag a corner handle; width and height are clamped to 200–10000 px (the contract). Each drop sends one `PATCH …/frames/:artifactId`; the page re-lays out at the new size.
- **Interact on a frame:** with Interact, the pointer goes to the page inside the frame, as in #666; dragging inside a frame never moves it.
- **Zoom controls** float at the canvas's bottom right (the one shadowed element on the canvas, with the comment popover): Fit all (Shift+1), Zoom to frame (Shift+2, disabled with no frame selected), −, the zoom % (click: back to 100%), +.
- **Opening view:** Fit all. On phone, the board opens zoomed to the first frame (top-left), since Fit all is too small to read there; Fit all is one tap away.

**Marks on a frame:**

- The #666 pipeline per frame: a mark belongs to the frame's artifact and the version it was drawn on; its stored anchor (selector plus fractions, with page coordinates as fallback) is in the page's own pixels.
- The overlay is one screen-space layer over the canvas. Each mark's page point maps through the frame's placement and the zoom (screen = (frame.x + page.x) × zoom + pan). So stroke width, badge size and the comment popover stay at #666's sizes whatever the zoom.
- Pen marks in a frame that is a placeholder are not drawn; its tag still shows the unsent count.
- **Commenting a new mark** (state "Marking a frame"): #666's popover, with the frame named in its header: "④ New circle · Tidewater pricing page · v3". The new mark takes the next number on that artifact.

**Live update:** when an agent calls `artifact_update` on a frame's artifact, that frame reloads in place (if on screen), its tag's version changes and the cyan cue shows. Frame moves by an agent arrive the same way (rowUpdated `artifactBoard`); a frame Chief is dragging at that moment keeps his position.

### 3. Chat panel (one per board)

- **Chat with** picker: the default is the session that made the board, tagged "Made this board". Otherwise #666's picker.
- **Tabs:** Chat | Marks `6` `4 not sent`, for the whole board.
- **Composer strip, grouped by frame:** "4 marks from 3 frames will be attached", then one pink-outlined group per frame: the frame's short title (truncated at 170 px, full title and version in the tooltip) and its marks' badges. A click on a badge opens the Marks tab, selects that mark and zooms to its frame.
- **Sending** attaches every frame's unsent marks (the contract's `boardId` send); each flips to "Sent 14:31".
- **A sent message** shows "2 marks attached Home ① · Pricing ①": grouped the same way, with outlined badges.
- **Marks tab:** one group per frame that has marks, in board order: a sticky header with kind icon, title, latest version and "Zoom to frame" (link). Rows are #666's (badge, comment, version pill, sent state, tool, selector, snippet). A footer line names the frames with no marks.
- **Board link card** in any chat: #666's link card with the boards icon, "Board · 6 frames · tidewater" and "Open ›". The same card works in the board's own panel, quick chat and the Sessions chat.
- **Empty board, empty chat:** a capability statement (the agent can place existing artifacts, make new ones onto the board, and move, resize and remove frames) and three starter prompts. Clicking one puts its text in the composer.

### 4. Empty board

- The canvas shows "No frames on this board yet" and says agents place artifacts here; the chat panel holds the starters. The markup tools and zoom controls show disabled. There is no "Add artifact" button: agents place frames (the contract has no add route for Chief).

### Phone (400 px)

- Header: back, title, frames chip. Markup bar: the five tools as 40 px icon buttons (as #666). Zoom: Fit all, −, %, + at 40 px; Zoom to frame is left out.
- Chat: #666's bottom bar "Chat with UI/UX Designer · ④ to attach", opening the 78% sheet.
- One finger pans with Interact, or draws with a pen tool; two fingers pinch-zoom. Moving and resizing frames is desktop-only in this increment (the tags and handles show, but touch drags pan).

## States drawn

| State                                                                   | Strip button          |
| ----------------------------------------------------------------------- | --------------------- |
| Board list                                                              | Board list            |
| No boards yet                                                           | No boards yet         |
| Board with 6 frames, fit all, one live update, unsent marks on 3 frames | 6 frames, fit all     |
| Frame selected (handles, size readout)                                  | Frame selected        |
| A frame being marked (popover)                                          | Marking a frame       |
| Marks grouped by frame                                                  | Marks tab             |
| Frame coming on screen as a placeholder                                 | Panned: frame loading |
| Empty board with starters                                               | Empty board           |

Hover, focus and pressed states are #666's. Board loading and board not found are #666's viewer states with "board" for "artifact" (not drawn again).

## Assumptions (decided here; say if wrong)

- **Name tag is the drag handle**, not the frame body, so Interact and the pens inside a frame never move it by accident.
- **Zoom floats bottom right** instead of joining the markup bar: the bar is full at 1040 px, and bottom right is where canvas tools put it.
- **No minimap, no frame list panel:** Fit all and the Marks tab's "Zoom to frame" cover navigation for about 10 frames.
- **Placeholders show the title, not a snapshot.** A snapshot needs stored images, which the contract does not have.
- **Chief cannot add or remove frames in the UI.** The contract gives him drag and resize only; agents add and remove.
- **Phone opens at the first frame**, not Fit all.

## Open questions for Chief

None block the build.

## Parked (not drawn)

- Add, remove or reorder frames from the UI; frame snapping and alignment guides.
- Minimap or frame list for boards past about 20 frames.
- Rename a board in the UI.
- Arrows between frames, multiplayer cursors and PNG export (out of scope per the card).
