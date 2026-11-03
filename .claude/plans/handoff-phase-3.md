# Handoff: execution slice 1, phase 3

Resume at `phase-3/step-7`, the screenshot pairs for item 7. Everything else in phase 3 is built,
tested and committed (5a8a1bc, dc92620, 7a40bdf and the commit carrying this file); the gate was
green on that tree.

## Done

- Items 1 to 6, server and shared: migration 66 edited in place (checkRuns `projectId` and
  `checks`, the `("taskId", "id" DESC)` index, the header, ON DELETE probes in the step file); runs
  fixed to what they recorded, a frozen copy of the tree, node_modules binds, the exclude file read
  only as a regular file; check output fenced, and every hub block built by `hubBlock`, which strips
  hub-message tags; TaskView.latestRun as a summary and `GET /tasks/:id` with the whole run; a
  settle failure settles as an error and the runner starts after `rerunInterrupted`; the PATCH
  exitTest and needsReview note fixes. Board contract, tool descriptions and the decisions doc
  updated. `bun run validate`, `bun run test` and `bun run test:migrations` passed.
- Item 7, client: `PanelSections.tsx` shows a same-status event as "<who> noted: <note>";
  `WaitingBlock.tsx` `askingSession` skips notes. Client type-check passed.
- The parked items: one entry, "Acceptance check runs: review leftovers from execution slice 1",
  in `.claude/plans/parked.md`.

## Left

The design-fidelity screenshot pairs for item 7: the card history panel with a note line, desktop
and about 400 px, beside `docs/mockups/task-board.html`'s card history panel. Not taken because:

- this worktree's stack (`planning-tool-bbe2cf67`) runs a server process started before phase 2
  (`bun start`, no reload) against a `hub` database with no migration 66, so no card in it can
  have a note line; the old API refuses `checks` on PATCH;
- getting one means restarting the server service and migrating that database, which the project
  rules put behind `bash scripts/migrate-rehearse.sh` run from the main checkout;
- the mockup has no note state and opens a card only on a click (no deep link), so its side of the
  pair needs a scripted browser (the host has Playwright's chromium under `~/.cache/ms-playwright`
  but no driver package).

To finish: with the owner's go-ahead, rehearse and migrate the stack's database, restart the
server service, give a card a check through `PATCH /api/v1/tasks/:id` (that writes a note line),
then screenshot `/board?card=<id>` on the client port (25261) at desktop and 400 px, and the
mockup's card history at the same sizes, into the session scratchpad under a folder named for the
dispatch. Then delete this file.

A throwaway card, #44 "History note check (phase 3 screenshot)", was made in that stack's database
during the attempt and moved to cancelled.
