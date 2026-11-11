# UI standards

Locked decisions for the hub's interface. A line lands here only after Patrick agrees to it.

## Direction

- Clean and modern. No decorative effects: no glow, scanlines, grid backgrounds, hover shadows or dissolving edges.
- Goals: looks good, intuitive, and shows what is happening at all times.
- North-star reference: the "CyberDefend" dashboard (globe centre, panels around it).
- Current approved design: `docs/mockups/hub-draft-4.html` (earlier drafts are kept beside it).

## Look

- Palette: Arc Graphite. Neutral near-black base; cyan is the one accent, used only where something is live or clickable. The one exception is org chart lines, coloured by type: delegate blue (`#5b8def`, solid), consult purple (`#a77cf0`, dashed).
- Type: Geist for everything, Geist Mono for numbers and code; labels in sentence case.
- Surface: one continuous surface split by 1px hairlines, not floating cards. The frame (top bar, top strip and side panels) sits a shade lighter than the work area in the middle, as the approved mockup draws it (frame `#0e1013`, work area `#0c0d0f`).
- Corners: 3px on panels and controls, 2px on chips; no pill shapes.

## Navigation

- Top bar: logo mark, sections left-aligned, the always-on meters, a chat icon, the avatar. No search, alerts or theme buttons.
- Always visible in the top bar: context fill of the current session, the 5-hour window, weekly usage. The usage meters follow Claude's own limit windows (a rolling 5 hours, and the week), so they show how close you are to being stopped. A meter turns amber from 80%.
- Selection: one look everywhere. Selected items get a raised fill, plus a cyan edge where they mark location (bottom edge on tabs, left edge on lists).
- Approvals live on an Inbox page; its nav item carries an amber count of what waits.
- Quick chat: the chat icon opens a chat over the right side of any page. The Sessions page stays the full view, and a quick chat can move there.
- Quick chat uses the same transcript as the session centre pane: your bubbles, the agent's narration and final answer, dispatch cards. With no agent pane beside it, its own tool calls show inline as collapsed rows you can open.

## Sign-in and account

- Approved design: `docs/mockups/login.html`. Sign in and Create account are one centred card with no top bar: the mark, the title, the fields, one full-width button, and a footer linking the other page.
- Every page but these two needs a signed-in user; a signed-out visit goes to sign in and returns where it was headed after. A session that ends while the app is open lands on sign in the same way.
- The cursor starts in the first field: Email on sign in, Name on create. While the hub answers, the fields are held and the button says what is happening ("Signing in…").
- A wrong email or password gets one red banner that names neither field; the email stays, the password is cleared and takes the cursor. Too many attempts shows in the same banner.
- Create account shows every error at once, each under its own field, and the password's error takes the place of its hint. An email that already has an account says so under Email, with a "Sign in" link.
- Settings › Account shows your name and email, read-only, and a small Sign out button; signing out lands on sign in.
- Approved design for the account menu and the Password card: `docs/mockups/account.html`. The top bar's avatar shows your initials and opens a small menu under it: your name and email as plain text, then Account settings and Sign out. Enter, Space or a click opens it with the cursor on the first item; the arrows move and wrap; Escape closes it and returns to the avatar. Sign out reads "Signing out…" while it waits.
- Settings › Account has a Password card under the account card: Current, New and Confirm new password, and a small "Change password" button. A too-short or mismatched new password is caught on submit, both at once, before anything is sent. A wrong current password is cleared and takes the cursor; the other two keep what was typed. A change keeps this browser signed in, signs out every other one, and says so in a green banner that stays until a field is typed in. There is no reset link and nothing is emailed.

## Hub page

- An overview of everything that matters, on one screen with no scrolling.
- Top: a full-width strip of today's numbers, with room to add more.
- Left: agents, each with its current step and a one-click action. Amber when one needs you.
- Centre: the globe (sessions orbiting their projects), with spend and limits below it. Limits show the pace projection to reset.
- Right: inbox, activity feed, projects.

## Workspace pages

- Command Deck: list on the left, the work in the middle, a live telemetry column on the right.
- Chat gets wide reading room; long answers never sit in a squeezed column.
- Session page, agents view: the chat you talk to shows each dispatch as a live card (agent, task, current step, sub-agent count, cost).
- A dispatch card stays where the dispatch happened and updates in place; it is never re-added further down. What the conductor says about it later lands at the bottom, in time order.
- The right pane is the dispatch tree: every agent and the agents it dispatched, running in parallel, each with status and current step. Finished agents stay, dimmed.
- Clicking a card or a tree row shows that agent's live thinking, tool calls, command output and replies below the tree, with a breadcrumb and approvals inline.
- Every dispatched agent is its own session and can open full-width.
- The agent pane keeps the tree pinned at the top; only the selected agent's stream scrolls.
- The agent pane's foot has that agent's own message box plus Pause and Stop. Finished agents show a note in its place.
- Composer: a text box you can drag taller from its top edge. Enter adds a new line; Ctrl+Enter (Cmd+Enter on a Mac) sends.
- Your messages sit on the right in a cyan-tinted bubble; the agent's sit on the left, unboxed, under its name.
- A message you send while the agent is busy shows as queued (dashed outline) with what it is waiting on: "Reaches executor after its current step: bun test, 0:08". While that step can be stopped, a small amber "Force send" sits beside it: one press, no confirm, stops the step and hands over your message at once, and its tooltip warns that a running command is killed and unfinished text is lost. The same appears in the sessions chat, quick chat and the agent pane.
- Mid-turn narration is small and dim; the final answer gets full typography and a "Final answer" footer with time, tokens, cost and Copy.
- Session list rows: context reads as "62% · 124k / 200k" above the row's bottom edge, which fills to the same share (amber from 80%).
- The conductor is an agent like any other in the pane: select it to see its own tool calls, dispatches included.
- Markdown renders on both sides: headings, lists, tables, links, and code blocks with a language label and a Copy button. HTML an agent writes is shown as code, never rendered into the page.
- Library editors fit one screen: settings split into tabs or groups, never one long scroll.
- Bulk editing is a first-class feature wherever a list can be edited: agents get full bulk edit, rules and runbooks get roles-only bulk edit (what differs per item, such as content, trigger, name and description, is never bulk-editable).
- Bulk edit is the single-item editor, same tabs and lists (search, filter chips, sortable columns including the "Have it" count, and a click on a row for its description and a preview), with three differences: rows show how many of the selection have each item ("2 of 3") with a half-ticked box for some; mixed values are labelled ("mixed: opus ×2, sonnet ×1") with a Keep option; and nothing saves on tick. Changes are staged and counted on each tab, and "Review and save" opens a dialog listing what each selected agent gains, loses or changes, with token deltas, before anything is written. Fields that differ per item (an agent's definition) are not bulk-editable. Rules and runbooks use the same view with one section only, their roles: the same "2 of 3" role chips and staging, a side panel listing the agents affected with token deltas, and a review that says, per role change, how many agents it joins to or takes from each item.
- Every table column that can be ordered sorts: click the header to sort, click again to reverse, and an arrow marks the active column and direction. Numbers sort by value (1.9k above 980), text alphabetically; number columns start high to low. A list with no column header, such as the Library sidebar, carries a row of the same header buttons under its filter chips (agents: name, model, tokens; rules: name, trigger, tokens, agents; runbooks: name, tokens, agents).
- Every list has a search box and filter chips. Library sidebar: agents by Live and model, rules by trigger, runbooks by use.
- Every "attach many" relation (tools, rules, runbooks, projects) uses one list: search and filter chips on top, a one-line summary of what is attached and its token cost, then dense one-line rows (36px) where the checkbox is the attachment. Click a row for its description and a preview.
- Tools are grouped: built-in or custom, then by category (file access, shell, internet access, planning and notebooks; custom groups such as hub management and git). Each group header collapses, shows how many are attached and their token total, and has one checkbox that attaches or detaches the whole group. Filter chips include Built-in and Custom; sorting applies within each group.
- Roles link rules and runbooks to agents. An agent has one or more roles; a rule or runbook has one or more roles; the agent gets everything sharing a role with it, including items given that role later. Hand-attached items add to that, and unticking a role-linked item excludes it from that agent only.
- An agent's rules and runbooks tabs group by why each item is there: "Via <role>" for each of the agent's roles, then "Attached by hand", then everything else grouped by role. An item two roles bring in appears once, under the first, with an "also <role>" note, and counts once in every total. Excluded items stay in their role group, struck through and marked "excluded".
- Roles are set on the agent (Identity tab) and in the rule and runbook editors, always through a picker: focus it to list every role with where it is used, type to filter, and a "Create role" row appears for a name that does not exist yet. No role is ever free-typed, so a typo cannot create a second spelling. Before a role is added to a rule, the editor shows how many agents it would join and the tokens it adds to each.
- Anything that could be read two ways carries a tooltip: role groups, "also" and "excluded" notes, filter chips, checkboxes, and role fields.
- Text areas that hold real prose (descriptions, definitions, rule and runbook content) can grow. A fixed-height box gets a drag grip underneath; a box that already fills the space left gets an Expand toggle that folds the other fields away. Neither ever makes the page scroll: growing one box shrinks the fill box beside it, and long text scrolls inside its own box.
- Rules and runbooks open in their own editors from the library sidebar. A rule's or runbook's side panel shows its token cost and which agents use it, with a search box, filter chips and a checkbox per agent to attach it to more.

## Usage page

- Approved design: `docs/mockups/usage.html`. Its own top-bar section, Usage, placed before Settings. It shows where your tokens and time go, per agent, chat, task and plan, and each one's share of the weekly limit.
- One Claude account at a time: each account has its own plan limits, so the page never mixes two. It opens on the default account; an account switch in the toolbar (the default tagged "default", shown with two accounts or more) moves everything to another: the header, the tiles, the weekly chart, every lens and its details, the scatter and the right-hand column. There is no view of all accounts together. Switching reads everything again, closes an open agent and every expanded row. An account other than the default is in the address with the rest.
- An account line heads the page: "Account", the account's name, a Default chip on the default one, and when its week resets ("Week resets Monday 00:00", in your time zone). Each account's week starts from its own reset, so This week and Last week differ between accounts.
- Header: the 5-hour window, this week, and tokens per 1% of the week, all the account's own. The two percentages are that account's live figures from the plan-limits source; each says when it resets and where it is on pace to be at reset. A 5-hour window that has reset, or that reads 0% with no reset, shows 0% and "No window open. The next run on this account starts one." The top bar's meters stay global: they show the newest report among your accounts and name it.
- This week carries a cumulative chart of the week's use against the weekly limit, with last week's line, the line on pace to reset, a "Now" marker, and labels at the right edge.
- Tokens per 1% is an estimate, tagged as one, and every share of the week on the page is an estimate shown as such ("≈"). The hub learns it for each account from that account's own weekly reports and tokens, so one account can be calibrated while the other is still learning; how it does that, and when it counts as calibrated, is in `server/modules/claude/planLimitHistory.ts` and `client/src/features/usage/logic/estimate.ts`. While it is learning the header reads "Learning" with a count, every "of week" figure reads "learning", and the weekly chart is drawn in tokens with no limit line. A user with no account sees "No account" in its place.
- Under the header, four tiles (tokens, agent time, runs, findings) for the range, each with its change on the range before.
- A toolbar switches the lens (Agents, Chats, Tasks, Plans, each with its count), the range (Today, This week, Last week, All time) and the account; a search box and filter chips with counts sit under it. The account, the lens, the range and the open agent live in the address.
- An account that ran nothing in the range shows one line in place of the list and its chips: "VPM Solutions ran nothing today." (this week, last week, yet).
- Agents lens: a scatter of the reviewers, tokens per run across and findings per run up, dots sized by runs, with "Cheap, finds a lot" and "Expensive, finds little" named in their corners and a short reading beside it (with one reviewer, the reading names it and its findings per million tokens). Then a sortable table: runs, runs per day as a sparkline (runs per hour on Today), tokens with a bar of their share, of week, time, time per run, a muted cost column (estimated at API prices), and a "Reviewers and verifiers" column group (findings, per run, found any, rounds). Figures an agent does not have show a faint dot and sort last.
- Chats, Tasks and Plans lenses: one sortable table each, with a muted cost column. Chats: sub-agents, tokens, of week, time, a status chip (Running, Stopped; an idle chat shows none) and filter chips Planning, Other chats and Running now. Tasks: plan, rounds, findings, tokens, of week, time and a status chip (Done, In review, Needs you, or the board's name), with chips Done, In review, Needs you and 3 or more rounds. Plans: tasks, a "Share by agent" bar (one colour per agent, keyed above the table) and a status chip (Done, Active, or the board's name, Cancelled or Parked), with chips Active and Done. Search matches a task's plan name as well as its title.
- A row in these lenses expands in place (click, Enter or Space; `aria-expanded`; the chevron turns) into what it is made of: a chat's dispatch tree with each run's card and round and its verdict, a task's worker and then its verifiers round by round (a verifier's findings are its chip's tooltip), a plan's planning chats and then its tasks. The detail loads on open, with a loading line and an error line with Try again. An open row stays open across a range change while it is still in the range.
- Each of those lenses ends with an "Outside any chat", "Outside any task" or "Outside any plan" row, shown only with no filter and no search, so the tokens, time and cost columns add up to the Tokens tile. Runs are never summed across rows.
- Phone (700px and under): the right-hand column goes and a tapped agent replaces the list with its detail and a link back to the Agents list (an arrow and "Agents"). Every table becomes stacked cards: name (and an agent's model chip) with its status chip, then tokens, of week and time, then a reviewer's findings, per run, found some and rounds on a line of their own. A Sort row replaces the column headers. The header stacks (this week full width, then the 5-hour window and tokens per 1% side by side), the tiles are two by two, the scatter drops its reading, and the lens, range and account switches and the filter chips scroll sideways inside their own rows. Every target is at least 40px tall, and the page never scrolls sideways at 400px.
- Counts such as runs do not add up across rows, and the page never sums them.
- The right-hand column: with nothing open, how the share of the week is worked out for the account in view, naming it (the wording is the client's `estimate.ts`, which also says that stopped runs report no tokens and shares read slightly high), and that account's plan-limit reports. A click on a row or a dot opens that agent: its figures, a one-line reading, its most common findings, and its runs, newest first. Escape or the close button returns to the estimate.

## Org chart

- Approved design: `docs/mockups/org-chart.html`. Its own top-bar section, with Design, Running and States views.
- Both views are one infinite canvas: no scrollbars and no grid. Drag on empty space pans, and so do the plain wheel, Space with a drag, and the arrow keys. Ctrl or Cmd with the wheel zooms toward the pointer; Ctrl = and Ctrl − zoom; Ctrl 0 resets to 100%; Shift 1 fits everything. Zoom runs from 25% to 200%. The canvas carries zoom controls, a minimap and a shortcuts popover.
- Design: seats drag freely and snap to 8px. A delegate line is drawn from a seat's bottom handle, a consult line from a side handle, and a line from You (the owner) to a seat from the owner's bottom handle; it changes only what the seat's agent is told. Illegal drops are refused with the reason. Each line has its own lane and port, and no line crosses a box or shares a segment.
- Running: one tree per project, side by side. Each tree is rooted at that project's lead, and lines draw in as it dispatches. The "Running now" sidebar sits beside the canvas.
- A message in flight is a chevron that takes its line's colour (blue on a delegate line, purple on a consult), so the moving arrow says which kind of talk is live. Outcome chevrons keep their state colour: red failure, amber back brief, green debrief.
- The project page's tree is this same Running view filtered to one project: one canvas and tree component, used by both pages.
- A project lead is a position, not a seat or a role: the session that crossed into the project. Its own project is set, and its dispatcher's project is empty or different, or it has no dispatcher because you started it there. Any agent can be a lead; an agent with no project (the user's top-level agent, whatever it is named) never is. Lead copy never names a specific agent: the direct chat says "whatever dispatched it is not in this conversation". Two dispatches entering one project at once make two leads, each with its own tree, and "Talk to lead" asks which. Every "Lead" badge, chip and button carries a tooltip with this definition.

## Projects page

- Approved design: `docs/mockups/project-page.html`. It shows what is happening in one project; the Sessions page shows everything.
- Left: the projects list, with search, filter chips (running, needs you, idle) and sorting. Status comes from the sessions in the project's tree.
- Centre: the project header (branch, repo, status, today's spend and tokens, "Talk to lead"), then this project's live tree on the org chart canvas, with the lead's chat docked underneath. A drag grip between them sets the split. The docked chat only ever holds the lead.
- Right: a column as wide as the Sessions page agent pane, with three tabs. Activity is that agent pane scoped to the project: the dispatch tree pinned on top (search and filter chips, where a filter dims rows and keeps their ancestors), and the selected agent's stream below it with its own message box, Pause and Stop. Recent lists finished sessions. Library lists the rules and runbooks the project's agents can get, each marked Project or Global.
- Clicking a node on the canvas, a Recent row or a dispatch card selects that agent in Activity; it never replaces the lead chat. The lead selected in Activity points to the docked chat instead of offering a second message box.
- A project with nothing running shows an empty state; its "Talk to lead" starts a session, which becomes the lead.
- Section tabs run along the header's foot: Overview, Library, Credentials, Toolchains, Git, then Editor (VS Code in the browser on this project; see Editor).

## Inbox and reviews

- Approved design: `docs/mockups/inbox-library-changes.html`. The Inbox holds everything waiting on you, filterable by kind, with what is decided folded under it. List on the left and the selected item filling the rest; at phone width the list and the item take turns, with a back button and the actions pinned to the bottom. The same review view will later open from a task card in the board's "in review" column.
- Built today: library changes, an agent's request to create or change an agent, rule or runbook. Reviews, approvals and plans have no data yet, so they have no filter chip and no item.
- A library change shows the agent's reason, then what it changes. An agent: a table of the fields that differ (tools as chips, added green and removed red), a "Permissions widened" box whenever it gains a tool or a project, then a line diff of its definition. A rule: trigger and globs before and after, then a content diff. A new runbook: its fields, then its content as all added. The diff is side by side, or inline (the default at phone width), and is computed in the browser.
- Approve applies the change and says so; Reject asks "Why? The agent reads this" and sends the note to the agent. A request whose item changed since it was proposed is marked Stale and cannot be approved, only rejected. A refusal from the hub shows its message in a banner. A decided item shows the decision, your note and no actions; a request the same agent replaced with a newer one reads "Replaced by change N".
- A review is a pull request scoped by the agent that asks for it: this turn, the session, the last N commits, or the branch against dev, and you can change the scope. It shows the agent's summary, test and lint results, the changed files with a "viewed" tick, and a side-by-side or inline diff with notes on lines.
- Reviews are read-only. Approve lets the agent carry on; Deny rejects with your reason; Request changes opens the agent's session with your line notes as its message. "Open in editor" jumps to the file in the editor.

## Editor

- The Editor is a section of the project page: the last tab along the project header's foot, after Git. It is VS Code in the browser (openvscode-server) on that project: extensions from Open VSX (oxc, Prettier, ESLint), the TypeScript server, the full project tree, git, and a terminal. It runs inside the project's sandbox and is reachable only on loopback, signed in with a one-time ticket the editor's host trades for a cookie of its own (`docs/editor.md`, "Signing in to an editor").
- The project is the page's project, so the editor has no project picker; the explorer is titled with the project's name, and choosing another project in the projects list opens that project's editor. The tab takes the centre and the right column, with the hub bar on top and VS Code filling the rest.
- Every agent works in its own git worktree, and so do you; nothing shares a working copy. The hub bar has a worktree picker: yours by default, any agent's (with its status) to see or fix its work, or "New worktree from <base branch>", which makes one of yours and opens it; with one of yours open, the picker also removes it, asking first when it holds work kept nowhere else.
- The hub bar also shows the branch, how many agents are working in their own worktrees, and how many files in the open worktree are changed but not committed. Every worktree opens editable. One whose agent is still running shows an amber warning that your edits land on its branch while it runs, since you and the agent may edit back and forth; one whose agent is waiting or done opens with no warning.
- Git writes go through the hub bar: Commit… stages and commits through the hub's own git tools. The editor's repository access is read-only, so VS Code's Source Control view only shows state.
- "Close editor" with uncommitted files asks: Commit, Keep for later, or Discard (which asks again; in an agent's running worktree that second ask also says some of the files may be the agent's work in progress). Nothing is committed or thrown away on its own; kept changes stay flagged everywhere until dealt with, and the Editor tab carries an amber count of the uncommitted files in the worktree the editor has open, yours unless you picked another.
- Phone width: the hub bar stacks with the picker across the full width, VS Code fills the tab, and the explorer opens over the editor from the activity bar's Explorer icon instead of sitting beside it.

## Still open

- Plan-limit data: the top-bar meters, the usage chart and any per-turn "% of weekly" all need the plan's 5-hour and weekly utilisation. The SDK reports tokens and dollars per turn, not plan share; where the share comes from is unproven, so it needs a spike before those views are built. Until then a turn shows tokens and dollars.
- Hub globe: the orbit concept is real; its rendering is a placeholder.
- Roles need their own table, separate from the project tags table: tags are labels, roles change what an agent loads.
- Server work the agents view depends on: the session socket sends only thinking, answer, context, cost, delivery, turn end and error. It also needs tool calls, command output, and dispatches, and a session needs a link to the session that dispatched it. Pause needs the hub to hold an agent before its next tool call, since the SDK has no pause of its own.
