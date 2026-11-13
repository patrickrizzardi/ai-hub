# Host access: mockup notes

Mockup: `docs/mockups/host-access.html` (card #338, plan #334). The index at the top jumps to each state. Each screen has a desktop frame and a 400 px frame. Every agent, session, command, path, count and time in it is **sample** data. The login URL host `access.example-provider.net` is a placeholder: no zero-trust provider has been chosen, so the copy says "access provider" and never names one.

## User goal

The hub admin lets an agent look at the hub's host and, for a short time, run commands on it. He must always know:

1. which agents may observe the host, and which may run commands on it;
2. whether an admin session is open, for whom, and when it ends;
3. what ran on the host, why, and what came of it.

The three surfaces answer these three questions in order. All three are seen by the hub admin only.

## Design brief

- **Concept:** a key sign-out register. The host is one key: one holder at a time, a stated reason, a time out and a time due back, and every use written down.
- **Mode:** productive. This extends the hub's existing design (`docs/design/ui-standards.md`, the project's design decision record), so it follows that record. No direction sketches were made, because this is an extension and not a new surface.
- **Adjectives**, each with the decision it drives:
  - _Bounded_: time always reads two ways, the time left and the clock time it ends ("18:24 left · ends 14:52"). An open session cannot be extended; a new one needs a new login.
  - _Accountable_: every audit row carries the agent, the session (linked), the reason and the exit code. The session strip links to its own commands in the log.
  - _Unpushy_: opening a privileged session is never the loudest button on a page. "Open admin session" is a neutral button; only "Open login page", the one step left mid-flow, is solid cyan.
- **Colour:** Arc Graphite as it is. Cyan means live or clickable (an open session, a running command). Amber means time is short (under 2 min) or something needs a look (truncated output, interrupted). Red means an error, a failed command or a non-zero exit, plus the "End now" text. Green means done. No new colours.
- **Type:** Geist, with Geist Mono and tabular figures for clocks, times, exit codes, tool names and commands. Both are house faces.
- **Default look avoided:** a red "DANGER" modal with a big timer ring, plus a green-on-black terminal tail as the audit log.
- **Ownable element:** the **lease strip**. An open session is drawn as 30 one-minute ticks that go dark as time passes, with the end time printed at its end ("ends 14:52") and a rule under it (opened · +15 · +30). Login uses the same strip with 10 ticks. It turns amber under 2 min.

### References (outside the product's domain; none supplies more than one part)

1. **Key-control sign-out registers** (locksmith and hotel key logs: holder, key, reason, out, due back). These gave the audit columns and the rule of one holder at a time.
2. **Pay-and-display parking tickets** (they print the expiry time, not a countdown). These gave the absolute "ends 14:52" beside every clock.
3. **Single-line railway token working** (one token per section of track; no train enters without it). This gave the disabled copy that names who holds the host and until when, with a link to that holder.
4. **Ship's deck log** (entries written at the time, never edited; "interrupted" and "pending" noted as such). This gave the status words: an entry never shows "done" until the host says so.

### Layout against the category template

Without colour and type:

- **Tools tab:** it **matches on purpose**. It is the house "attach many" list, with two more groups. The only additions are the "only you see this" tag and a one-paragraph note under the admin group.
- **Session control:** it **differs**. The common pattern is a modal or a header button with a toast. Here it is a strip of its own under the session header that holds every state in place, with a sentence, a clock and at most one action.
- **Audit view:** it **matches on purpose** the admin log-table template (filter bar, sortable table, pagination), because the hub's tables already teach it. It **differs** in two places: a "what holds the host now" bar sits above the filters, and rows open in place instead of in a side panel, because the output needs the full width.

## Screens and what they decide

### 1. Agent Tools tab, host section

- **Two groups, Host · observe and Host · admin**, after the other custom groups. One group box can then never grant the admin tools along with observe. Each group's box ticks only its own tools.
- **Who sees it:** only the hub admin. The server leaves the groups out for every other user, so the client draws nothing: no placeholder, no count, and no "Custom" chip total that includes them.
- **The admin group's note** says admin tools do nothing on their own: commands run only in an admin session the admin opens and signs in to, one at a time across the host, 30 min at most. This answers the obvious worry at the point of granting.
- **Ticking stages a change**, like every tool (cyan wash, "staged" count, Save bar). Nothing new.
- **States:** default, hover, focus, staged and mixed group are drawn. Disabled is n/a, because no org line or board setting holds host tools. Loading, empty and error are the Tools tab's own, unchanged.
- **Tasks served:** grant observe; grant admin; understand what admin grants before ticking it.

### 2. Admin host session control (session panel)

- **Placement:** a strip under the session header (title, badges, Images · Rename · Hand over) and above the transcript. It scrolls with the header and is not sticky. It is 56 px tall in its one-line states.
- **Shown when:** the viewer is the hub admin and the session's agent has at least one host tool. With observe only, it shows disabled with a reason. With no host tool, it is hidden.
- **Every state names itself in text** on the left ("Host" + "no admin session", "awaiting your login", "admin session open", "ended", "could not open"), so colour is never the only signal.

| State | What it shows | Action |
| --- | --- | --- |
| none, ready | Agent can observe; open a session to let it run commands. | **Open admin session** (neutral). Press → "Opening…" spinner (1–10 s); past 10 s it becomes the unreachable error. |
| none, disabled: held elsewhere | "One admin session at a time." The holding session (link), its agent, and "open until 14:52" or "waiting for your login, until 14:31". | Disabled button. It enables itself when the holder ends. |
| none, disabled: no admin tools | The agent can observe but has no admin tools; link to its Tools tab. | Disabled button. |
| awaiting login | Login URL (read-only, middle-truncated, full URL in its tooltip) + Copy; 10-tick strip, "9:12 left to sign in", "closes 14:31". | **Open login page ↗** (solid, new tab); Copy; Cancel (no confirm). |
| awaiting, under 2 min | Same, amber clock and ticks. | Same. |
| open | Live dot, "18:24 left", 30-tick lease strip, "ends 14:52", command count, the last command and its status, "See in host log". | **End now** (red outline, one press, no confirm). Press → "Ending…" until the host confirms. |
| open, under 2 min | Amber clock and ticks, "ending soon". No extend. | End now. |
| End now failed | Red strip: "Could not end: the host did not answer. Agents can still run commands until it ends by itself at 14:52." | Try again. Persists until it succeeds or the session ends. |
| ended | Reason in bold, time, "N commands ran. See them". | Open new session (neutral). Disabled for "grant removed". |
| error opening: refused | The provider's own message, quoted. | Try again (neutral). |
| error opening: unreachable | "The access provider did not answer within 10 s. Nothing was opened, and no other session is affected." | Try again (neutral). |

- **Ended reasons**, one sentence each (the mockup's table has them all): expired, ended by you, ended by the agent (with its reason when given), login timed out, hub restarted, connection to the host lost, admin tools removed.
- **End now has no confirm dialog.** Ending is the safe direction: it can be undone by opening a new session, and a dialog would slow the one action that limits harm. It is one press, as Force send is.
- **Why "Open admin session" is not solid cyan:** the strip shows on every session of an agent with admin tools. A permanent solid button would be the loudest thing on those pages and nudge the admin to open privileged sessions. The session's dominant action stays the message box.
- **Phone (400 px):** the strip stacks. Label and clock go on one line, then the lease strip, then the action full-width at 44 px tall. Copy and Cancel sit side by side at 44 px.

### 3. Audit view: Settings › Host access

- **Placement:** a Settings page after Toolchains, for the hub admin only (absent from the nav for anyone else). Its nav item carries "1 open" while a session is open. Settings already holds the hub-wide admin pages (Secrets, Services, Toolchains). Its route is `/settings/host` (a URL page, not an in-page tab).
- **Top:** a "what holds the host now" bar: the open or awaiting session (linked), its agent and time left. With none, it reads "No admin session open" on a neutral fill. This keeps core status out of the table.
- **Filters:** search (command, reason, agent), level chips All / Observe / Admin (single choice, instant), Status and Agent selects, a date range (Last 7 days by default). Applied filters show as removable chips plus Clear all.
- **Table:** columns Time ↓, Level, Agent · session, Probe or command, Reason, Status, Exit, Show/Hide. Sorted newest first by default. Time and Exit sort. 40 px rows that grow to 2 lines; long cells clamp at 2 lines and show whole in the open row. The header is sticky (40 px). The table scrolls inside its own box on narrow widths. 50 per page, pagination at the bottom, no infinite scroll.
- **Level:** ○ observe (dim) and ■ admin (full strength): a shape and a word, not colour alone.
- **Status:** each is a glyph and a word. Running (cyan dot, pulses: live), done (green tick), failed (red ✕), interrupted (amber ▲), detached, pending (dashed ring, neutral). Detached, pending: the agent ran the command with `detached: true` (for example one that restarts the hub), so it runs on the host apart from the hub, and its result is not collected yet. The hub collects it later, often after it restarts, through the observe connection, and sends it to the agent. It does not depend on the session ending; the session may still be open. A detached command carries a "detached" tag before it in the command cell.
- **Open row:** the start time and duration, "output scrubbed of secrets before it was stored", Copy output, then the output in a 220 px scroll box. Scrubbed values show as `[scrubbed: secret]`, tinted. Truncated output carries an amber note: "Output truncated: showing the first 64 KB of 1.3 MB. The rest was not kept." A command with no output says "The command wrote no output." A running command shows its output so far and "Still running · 0:41".
- **Live updates:** rows that arrive while you read are held behind a "3 new entries · show" button above the table, so the table never jumps.
- **States drawn:** loading (skeleton rows keep the height; never "no entries" while loading), empty first use (what will appear + "Open the Library"), no results (chips + Clear filters), error (red banner, the hub's message, Retry; nav and filters stay), stale (amber "Live updates paused" banner, rows kept and dimmed, reconnecting spinner), new entries held.
- **Phone (400 px):** rows stack. Level and status come first, then the command, then the reason, then agent, time and exit. Tapping a row opens it in place. Filters fold into a "Filters · 1" button that opens a sheet. The sheet has an Apply button ("Show 212 entries"), because it holds several categories with counts.
- **Dashboard type:** n/a. This is a log table, not a dashboard.

### Top-bar indicator (proposal, outside the card)

While an admin session is open or awaiting login, the hub admin would see a chip in the top bar on every page: "■ Host open 18:24", amber under 2 min, "◌ Host login 9:12" while awaiting. Clicking it goes to the holding session. It is drawn small in section 2d and is **not** part of the card's scope: see open question 1.

## Motion

| Element | Spec |
| --- | --- |
| Spinner (Opening…, Ending…, reconnecting) | 12 px ring, one turn per 800 ms, linear, infinite. Off under `prefers-reduced-motion`, which leaves a static ring and the words. |
| Live dot (open session, running command) | Opacity 1 → 0.35 → 1 over 1.6 s, ease-in-out, only while the data is live. Off under reduced motion. |
| Clocks and lease ticks | Update once a second with no transition; a tick goes dark at the minute. No smooth drain, so nothing moves continuously. |
| Copy → "Copied" | Text swap for 2 s, no animation. |
| Row open/close | Instant. No height animation, so long output never animates. |

## Accessibility and contrast (values on the page)

- Text on the work area #0c0d0f: fg #eceef0 ≈ 16:1, prose #c3c8ce ≈ 11.4:1, dim #8b9199 ≈ 6.4:1, cyan #4fd1ff ≈ 11.3:1, green #3ecf8e ≈ 9.9:1, amber #f5a524 ≈ 9.6:1, red #f2555a ≈ 5.6:1. Faint #5d636b is not used for text.
- Checkbox and input edges are #8b9199 (≥ 3:1). The red outline of "End now" (≈ 2.1:1) is decorative; the button is found by its text (5.6:1).
- The focus ring is 2 px #4fd1ff with a 2 px offset everywhere: on the rail, the panel, the cyan button (through the dark gap) and the red-outline button. All are drawn.
- Phone targets: 44 px tall buttons, a 44×44 tap area around each checkbox, and full-width tappable audit rows.
- The page reflows to 320 px. The audit table scrolls inside its own box, never the page.

## Open questions for Chief

1. **Top-bar host chip.** Should an open or awaiting admin session show in the top bar on every page (drawn as a proposal in 2d)? Recommendation: yes. An open root-level session is the one state the admin must never lose track of, and the strip is only visible on its own session's page. It is outside the card's three surfaces, so it needs a yes before it is built.
2. **Where the audit view lives.** The mockup puts it at Settings › Host access. The alternative is a section inside an agent's Library page, which loses the cross-agent view. Recommendation: Settings.
3. **Observe-only agents see the strip disabled.** That tells the admin admin tools exist. The alternative is to hide the strip unless the agent has the admin tools, which loses the card's "lacks the tools" state. Recommendation: keep it as drawn.

## After approval

Carry these into `docs/design/ui-standards.md` (the project's design decision record): the lease strip (time left plus absolute end, ticks, amber under 2 min); the "one-press End, no confirm" rule for ending privileged access; level and status glyph sets for host commands; host tools as two admin-only groups; the audit page at Settings › Host access.
