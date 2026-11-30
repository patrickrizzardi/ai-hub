# Hub client

The hub's web interface: a Vite, React and TypeScript single-page app styled with Tailwind. It is a
bun workspace member (`"workspaces": ["client"]` in the root `package.json`), so its packages
install into `client/node_modules`.

## Running it

Everything runs through compose. `docker compose up client` starts the Vite dev server on
`127.0.0.1:5173` (`CLIENT_HOST_PORT` moves it). It forwards `/api`, including the session socket at
`/api/v1/ws`, to the `server` service, so the browser talks to one origin.

The home network never reaches the dev server. With the `lan` profile, `client-build` keeps a built
copy in `client/dist`, rebuilt on every change, and Caddy serves it at `https://hub.redact.digital`
beside the hub's `/api` (`docs/lan.md`).

`bun run type-check:client` type-checks the client and is part of `bun run validate`. Tests run with
the rest of the repo through `bun run test`; `bunfig.toml` at the root preloads a happy-dom
environment (`test-setup.ts`) that adds only the DOM globals, leaving `fetch` and `URL` to Bun.

`/dev/ui` renders every atom in its states. It exists only under `vite dev`.

## Folder structure

```
src/
  main.tsx            entry: providers, then the router
  app/                what wraps every page
    Providers.tsx       TanStack Query client and the shared tooltip delay
    router.tsx          the route table: /signin and /signup outside the shell, every other page
                        behind the sign-in gate (features/auth)
    AppShell.tsx        top bar over the work area; pages render in its <Outlet />; holds the plan
                        meters' and the Inbox's sockets, so their numbers are live on every page
    TopBar.tsx          logo mark, section nav (a section can carry a count), meter slot, chat icon, and
                        the avatar, which opens the account menu
  components/ui/      atoms: one small typed component per file, no feature knowledge
  components/canvas/  the infinite canvas (pan, zoom, minimap, shortcuts) and what every view of it
                      shares: the line router, the line layer and the notice card. The org chart's
                      Design and Running views use it; the Projects page will
  features/<feature>/ one folder per page or domain (hub, inbox, library, sessions, org, dev); its pages,
                      its components and its data hooks
  lib/                plain TypeScript with no React: class-name join, clamp, sort helpers
  styles/index.css    Tailwind import, font faces and every design token
```

A section appears in the top bar when it is added to `navSections` in `TopBar.tsx` and its route is
added to `router.tsx`. A feature imports atoms from `components/ui` and helpers from `lib`; atoms
never import from `features`. Import across folders with the `@/` alias (`@/lib/cx`).

## Design tokens

All colours, radii, type sizes and row heights are defined once in `src/styles/index.css` under
`@theme`, ported from `docs/mockups/hub-draft-4.html`, and the locked rules in
`docs/design/ui-standards.md` apply. Components use the token class names (`bg-hover`,
`text-dim`, `rounded-control`, `text-ui`) and no raw colours. Cyan (`acc`) marks only what is live
or clickable. Panels and controls have 3px corners, chips 2px, and nothing is a pill or carries a
glow or shadow. The two fonts, Geist and Geist Mono, are served from the `geist` package.

## Atoms

`Button`, `IconButton`, `TextInput`, `TextArea` (grows by a drag grip or arrow keys, held between a
minimum and maximum), `Select`, `Combobox` (type to filter, a "Create" row for a name that does not
exist), `Checkbox` (half-ticked state), `Tooltip`, `Dialog` (`size="large"` is a reading surface
that fills the screen at phone width; focus returns to what opened it), `Tabs` (count badge slot),
`FilterChip`, `SearchBox`, `SortableTableHeader`, `DenseRow` with `DenseList` and `DenseHeaderRow`
(36px rows, checkbox is the attachment), `CollapsibleGroupHeader` (an `actions` slot takes links and
buttons that never fold the group), `Badge`, `Meter` (amber from 80%), `EmptyState`, `Spinner`,
`Field`, `Icon`. `Tabs`' count can be a short phrase and `warn` colours it amber ("1 expiring").

The Secrets atoms: `ZoneHeader` (the head of a trust zone: `sealed` for what only the hub reads,
`exposed` with an amber tag for what agents can read), `RequiredCard` (a dashed amber card in place
of something the hub needs and lacks, with the one action that adds it) and `SealedTokenRow` (a
write-only value in a field's place: when it was saved and what can be done to it, never the value).

The session page's atoms: `UserMessage`, `QueuedMessage` (carries "Force send", or says "Held until
resumed" while the session is paused),
`AgentMessage` with `InterimLine` and `FinalAnswer`, `Markdown` (renders untrusted text: raw HTML is
shown as code, images are not loaded), `CodeBlock` with `CopyButton`, `EventRow` under `ToolEvent`
(with `ToolOutput`) and `ThinkingEvent`, `DispatchCard`, `AgentTree` (a `ListBox` of `ListItem`s with
a depth), `ApprovalBox`, `Composer` (a `TextArea` with its grip on the top edge; `variant="pane"` is the narrow box at the foot of the agent pane, with a slot for Pause and Resume; `variant="panel"` fills the column of a form, and `sendLabel`, `sendTip` and `blockedReason` turn its Send into a gated button such as the start panel's "Start session") and `Legend`.
`SegmentedControl` takes `look="cards"` for choices that carry a description and chips, as the start
panel's agents do, and `framed` to sit the compact row in its own well, as a switch between two views.

The Inbox's atoms: `KindTag` (what sort of item waits), `ToolChip` (a value in a list a change edits,
with a "+" or "−" marker when it is added or removed), `FieldTable` with `FieldHeadRow`, `FieldRow` and
`FieldNone` (the changed-fields table, before and after), `DiffFrame` holding `SideDiffRow` or
`InlineDiffRow` rows (the text diff in either layout), and `LineNote` (a note under a diff line).

Radix primitives supply the behaviour for dialog, tooltip, checkbox, tabs and select. Menus and
dialogs sit on a 1px hairline ring rather than a drop shadow.

## Pages

`/org` is the Org chart, opening on Design (Running is `/org?view=running`): Design edits seats and
lines on the canvas, Running draws the live session
trees (one per project lead, from `features/org/running`), and States is the key to what a node, a
line and a chevron mean. Running reads every session over GET, keeps it live from the socket's pushed
session rows (the Sessions page's cache) and `flow` messages, and takes a `projectId` to show one
project's trees, which is how the Projects page will reuse it. `/library` edits agents, rules and runbooks. `/inbox` is the Inbox: the library changes agents propose
with their write and delete tools (a new or changed agent, rule or runbook, a new role or a role's
new name, or deleting any of them; a delete shows what it takes away and approves as Delete; a
project's new one-line description, the one project edit an agent may propose; or several org chart
edits as one request, shown as its edits in order, what they do and the chart before and after, and
applied whole, with the new chart pushed to every open page),
newest first, with what is decided folded below. Each is read as a diff
(`features/inbox/logic` works out the changed fields and the line diff in the browser) and approved,
which applies it, or rejected with a note the agent reads. A request whose item changed since is
stale and cannot be approved. The list and the top bar's count are read over GET and kept live by
`libraryChange` rowUpdated frames on the app shell's socket. `/sessions` is the Sessions page: your sessions on the
left (top-level only, with search, filter chips and sort), the open one's conversation in the middle,
and the dispatch tree with the selected agent's stream on the right. New session drafts a row at the top
of the list and puts the start panel (agent, project, first message) in place of the conversation;
the hub's `sent` for that first message names the session and the draft becomes it. Pause and Resume
follow the session row's `pause` field. It composes the session atoms
and the Library's list parts, and reads through the Library's request and socket plumbing
(`features/library/api`). Its live state (what a turn is streaming, a message waiting for the agent)
is folded by `features/sessions/logic/live.ts` and dropped once the transcript holds the turn.

`/usage` is the Usage page (`features/usage`): eight tabs (Spend, Quality, Efficiency, Tools,
Reliability, Rules and picker, Waiting, Trends). Spend holds the plan windows, the tokens-per-1%
estimate and the range's tiles over a list by lens, with the Agents lens's reviewer scatter and
table and an agent's detail in the right-hand column; every other tab has its own tiles, tables and
side panel. It reads `/usage/*` over GET with the browser's time zone, validates each answer against
`shared/validation/UsageStats.ts` (Spend), `UsageTabs.ts` (Efficiency, Reliability, Trends),
`UsageCards.ts` (Quality, Waiting), `UsageTools.ts` and `UsagePicker.ts`, and reads again after its
socket reconnects; nothing is pushed to it.

## Server state

`Providers` holds a TanStack Query client. The transport rules in
`.claude/rules/transport-and-state.md` apply: REST for reads and writes, the websocket for live
events, and a reload over GET on page load and after every reconnect.

## Signing in

`features/auth` asks the hub who is signed in (`GET /api/v1/auth/me`, one query). `RequireSignIn`
renders the app shell only for a signed-in user, so no shell socket or query runs signed out, and
sends a signed-out visit to `/signin`, which returns it where it was headed (a sign-out returns
nowhere: the next sign-in lands on the front page). The session is the hub's HttpOnly cookie; the
client never holds a token. The hub renews the session as the app uses it, up to 90 days after
sign-in. Under the gate, a 401 from any request outside `/auth` and a socket the hub closes with
1008 (or that never opens) ask the hub again, through the transport's `onSessionLost`; a 401 answer
unmounts the shell, sockets included, and lands on sign-in. If the hub does not answer who is
signed in within 10 seconds, the gate shows "Cannot reach the hub" with a Try again. Whenever the
answer names someone new (a sign-in, up or out, a session that ended, or another user), the gate
empties the query cache, all but that answer, and the mutation cache.

The avatar in the top bar opens the account menu: who is signed in, Account settings (Settings ›
Account) and Sign out, built on the `Menu` atom. Settings › Account shows the name and email, Sign
out, and the Password card, which changes the password given the current one
(`POST /api/v1/auth/password`). The card checks the new password's length and its confirmation in
the browser before it sends anything; the hub then signs out every other browser of the user and
keeps this one. There is no password reset and nothing is emailed. The passwords typed into the
card never reach a query key or a URL, and the mutation that carries them is dropped once the hub
answers.
