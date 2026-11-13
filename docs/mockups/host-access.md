# Server access: mockup notes

Mockup: `docs/mockups/host-access.html` (card #338). This is the redo for Chief's revised layout, which has no Servers page and no admin-session strip. The index at the top jumps to each section. Every server, agent, command, fingerprint, count and time in it is **sample** data. The copy names no access provider; zero trust per server comes later and is not drawn.

## User goal

A hub user lets agents work on **their own** servers over SSH without losing control. The common tasks are:

1. Add a server and its key, check the hub reaches it as the right user, and confirm its host key.
2. Decide, per agent and per server, whether the agent can do nothing, observe, or run commands, and for how long. Change that in one click.
3. See what ran, why and with what result, and pull access at once when something looks wrong.

## Design brief

- **Concept:** a key cabinet with a sign-out sheet. You hang your own keys (servers) in Settings, hand each agent a key for a set time (Tools tab), and every use is written on the sheet (command log).
- **Mode:** productive. It extends the hub's existing design (`docs/design/ui-standards.md`), so it follows that record. No direction sketches were made: it extends existing surfaces (a Toolchains card, a Secrets group, a Tools tab group).
- **Adjectives**, each with the decision it drives:
  - _Owned_: everything here is the user's own. A dashed "yours only" tag sits on the SSH card, the Secrets group and the Tools-tab group, and a "Yours only" divider separates the SSH card from the hub-wide toolchains.
  - _Quick to change_: the access level is a three-segment toggle that applies at once, with Undo in a toast. There is no Save step (Chief stressed easy switching).
  - _Bounded_: a timed grant always reads two ways, the time left and the clock time it ends, with a tick strip. Admin defaults to a 1-hour timer, and a standing admin grant is marked amber.
- **Colour:** Arc Graphite as it is. Cyan means live or clickable (running, selected, links). Amber means a risk to read: the root login, the risk box, a timer under 15 min, a standing admin grant, a host key to confirm. Red means blocked or failed: a changed host key, a failed test or command, a non-zero exit. Green means ok or done. No new colours.
- **Type:** Geist, with Geist Mono and tabular figures for logins, fingerprints, times, exit codes and commands. Both are house faces.
- **Default look avoided:** a separate "Servers" admin page with a modal per server and a permissions matrix grid (agents × servers checkboxes).
- **Ownable element:** the **grant clock** on each Tools-tab row: one tick per hour of the grant, ticks going dark as it runs, and "2h 41m left · ends 17:40" beside it. It turns amber under 15 min, when the ticks switch to 5-minute steps. It carries over from the first mockup's lease strip.

### References (outside the product's domain; none supplies more than one part)

1. **Key-cabinet sign-out sheets** (who took which key, why, when, when returned). These gave the log columns and the "your servers / their access" split.
2. **Pay-and-display parking tickets** (they print the expiry time, not a countdown). These gave "ends 17:40" beside every time left.
3. **Light-switch three-way rockers / stage lighting presets** (one physical position per state, visible at a glance). These gave the three-segment toggle with a glyph per position, instead of a dropdown.
4. **Ship's deck log** (written at the time, never edited; "interrupted" and "pending" noted as such). This gave the status words.

### Layout against the category template

Without colour and type:

- **SSH entry:** it **matches on purpose** the existing toolchain card: a switch row, sections split by hairlines, a table, Add. It **differs** in the "Yours only" divider and in the inline lines under a row (root, host key) instead of modals.
- **Command log:** it **matches on purpose** the Services page pattern Chief named: rows in the card, and a row opens on a captioned code block with Copy.
- **Secrets group:** it **matches on purpose** the Git access card (fingerprint as the token's facts, Test, Replace; a dashed card for a missing key).
- **Tools tab:** it **differs** from both the tools list (checkboxes) and the category default (a permissions matrix). Each server row has a segmented toggle, a timer picker and Revoke.

## Screens and what they decide

### 1. Settings › Toolchains, SSH entry (per user)

- **Placement:** after the hub-wide toolchain cards, under a divider "Yours only: set per user. Nobody else sees or uses your servers, keys or log." The hub-wide cards get a matching "For every user" divider, so the difference is stated, not implied.
- **Switch:** "SSH to your servers".
  - **Off:** "No agent can reach your servers"; servers, keys and grants are kept.
  - **On with no key on any server:** a cyan info notice, then each server with its own **Set key** button. The button opens that server's dialog with the cursor in its key field. Settings › Secrets is mentioned as the other place, not as the route.
  - **On with no servers:** an empty state with Add server.
  - **Switch failed:** the hub's message under the switch.
- **Risk box:** shown once per user, inside the card, before the first connection. It says connecting is at your own risk, and asks for a non-root user with least privilege and observe by preference. It needs a tick plus Acknowledge. Until then Test is disabled and no agent connects; adding servers and keys still works. Afterwards it folds to "✓ Risk acknowledged by you, 12 Nov 09:14 · Read it again".
- **Servers table:** Server (name, note), Login (user@host, port, host-key state), Key (fingerprint and type only, or "No key" with a Set key button that opens the server's key field), Last test, and actions (Test, Edit, ⋯ menu: Set or replace key, Copy login, Delete server…). Actions are visible without hover.
- **Host key:**
  - **First test:** the hub fetches the key and stops. "The server offered this host key", with a hint for comparing it on the server, then **Confirm host key** (solid, the one way forward) or "Doesn't match".
  - **Changed key:** the server is blocked for every agent. A red notice shows the struck-through old key and the new one. **Confirm new host key** is red-outlined, never solid, because confirming is the risky choice.
- **Test connection:** logs in, runs `id -u`, disconnects.
  - **Testing:** spinner and target, 1–10 s, button held.
  - **ok:** "ok · uid 1001 · 140 ms · 13:02".
  - **Failed:** unreachable, refused, host key changed, internal address blocked or not configured, each with its own line (table in 1e).
  - **Root (uid 0):** an amber "logs in as root" badge plus a notice under the row with Edit login. It is a warning, not a block.
- **The key is set in the SSH entry itself,** in the server's add and edit dialog:
  - **Add:** the dialog has a "Private key (optional, you can set it later)" field.
  - **Edit:** the dialog shows "Current: <fingerprint>", a "New private key" field (left empty, the key is kept) and "Keep current key".
  - **No key yet:** Set key on the row, or the switch's "no key yet" notice, opens the dialog with the cursor in the key field.
  - **After saving:** only the fingerprint shows, with an inline "✓ key set 14:52" beside it on the row (no toast) and Test next.
  - **Same API:** it is the same call as the Settings › Secrets › Server access card, so both always show the same state.
- **Dialog fields and validation:** Name, Host and Port (one row: one address), SSH user, key. Name and SSH user are narrow fields. Every field is checked on submit, all at once: an error summary at the top links to each field, and each error sits under its field and says how to fix it. The key field is also checked on blur that it is a private key ("This is a public key (.pub). Paste the private key, the one that starts with '-----BEGIN'."). A root user is an amber warning under the field, and saving is still allowed. The buttons are Cancel, then "Add server" or "Save server", rightmost.
- **Delete:** a dialog names the server and the number of agents losing access, says a running command is interrupted and log entries stay, and that it can't be undone. The button reads "Delete server", and its failure state is drawn.
- **Command log:** inside the card, as Services shows an instance's log lines.
  - **Filters:** search, plus Server, Agent, Level and Status selects.
  - **Columns:** Time ↓, Level (○ observe / ■ admin), Agent · server, Probe or command, Reason, Status, Exit, Show.
  - **Open row:** the full command, start, duration and session link, then a code block captioned "Output, scrubbed" with Copy output, and an amber truncation line naming kept and total size.
  - **States:** loading (skeleton rows), empty, no results (chips and Clear filters), error (Retry; the card stays usable), new rows held behind "3 new entries · show", running output so far, no output, and detached pending.
  - **Paging:** 50 per page.

### 2. Settings › Secrets, Server access

- **Placement:** a new group in the "Held by the hub" zone after Git access, tagged "yours only". It holds one card per server: name, login, key fingerprint, last used, updated, Test, and Replace key. A server with no key gets a dashed card, "pi-sensors has no key", with Set key. With no servers, it points to Toolchains › SSH.
- **Same API, same state:** setting or replacing a key here is the same call as the key field in the SSH entry's server dialog, so both show the same fingerprint and state. The key text is never shown again after saving.
- **Key dialog:** shared with the SSH entry. Pasting a public key is caught: "This is a public key (.pub). Paste the private key."

### 3. Agent Tools tab, Server access

- **Placement:** a group after the tool groups, one row per server of the viewing user, tagged "your servers". The group header shows the counts ("2 observe · 2 admin · 1 none") and **Revoke all**.
- **Toggle:** None / Observe / Admin as three joined segments, 30 px tall (44 px on phone).
  - The selected segment gets the raised fill, a bottom edge and its glyph (– / ○ / ■), so the level never relies on colour.
  - It works as a radio group: arrow keys move, and one click changes the level.
  - The change applies at once, and a toast confirms it with Undo. A failed change rolls back and says so on the row.
- **Default:** observe, standing, for every server.
- **Picking Admin:** sets the timer to **For 1 hour** unless one is already set. The toast says so.
- **Timer:** a picker with four options.

  | Option | What the row shows |
  | --- | --- |
  | For N hours | "2h 41m left · ends 17:40" and the tick strip. Amber under 15 min. |
  | Until a card is done | "waits on #412 …" and the card's status chip. |
  | Until a plan is done | "waits on plan #334 …" and "3 of 7 cards done". |
  | Standing | "default, no end". Standing admin reads amber: "standing admin, no end". |

- **When a timer ends:** access to that server ends and the row goes to **None**, whatever level the grant was. The timer is the access the user gave, so nothing remains after it (the Software Architect decided this, backed by the Chief Architect). For 10 min the row reads "Ended 14:00 (4 h up) · no access now", then "No access". A standing grant, the observe default included, has no timer and never ends on its own.
- **Revoke:** sets the server to None and clears the timer, at once, with Undo. A running command is interrupted and logged so. A detached command keeps running, and its result still reaches the agent.
- **Flags on a row:** "▲ root" with "admin here can change anything"; "✕ host key changed" with "blocked until you confirm it" (link). A row with no key says so. All of these still take a grant.
- **States drawn:** no servers yet (link to Toolchains › SSH); SSH switched off (rows kept, dimmed, toggle disabled, a notice linking to the switch); change failed; loading; timer under 15 min; standing admin; the timer picker open.
- **Phone:** each server becomes a block: name and flags, the toggle full width (segments 122×44), then the timer, the tick strip and Revoke at 44 px. The timer picker opens as a bottom sheet.

### 4. Access requests (card #369, sections 4a–4f)

An agent can ask for access: server, level, timer (N hours, until card #N is done, until plan N is done, standing) and a reason. Every server, agent, card and time below is **sample** data.

**User goal:** decide a request in one read, knowing exactly what approving does to the access the agent already has, and what it goes back to after.

**Chief's rulings in force (approved with changes):**
- **Chat waits only in the session Chief chats with directly**, for 15 min. A sub-agent's request goes straight to the Inbox and never waits.
- **An approved request is temporary access, a layer over the agent's grant** (the *grant underneath*). When it ends (timer, card or plan done, revoked), the agent returns to the grant underneath; if that grant ended meanwhile, no access. One layer per agent and server: a newer approval replaces it and keeps the grant underneath.
- **"Can ask for server access" is greyed out** while the user's SSH switch is off or they have no servers, with a tooltip naming the fix. The wording may still change.
- **Inbox requests sit under the Changes filter and never expire.**
- **Turning the switch off withdraws waiting requests**, with Undo.

**Brief for this addition**
- **Concept:** the key cabinet's sign-out sheet gets a request slip. Signing it hands out a loan key for a time; the agent's own key stays on its hook, and the agent goes back to it when the loan ends.
- **Mode:** productive, extending this record. No direction sketches: it extends two existing surfaces (the question card and the Inbox change request).
- **Adjectives:** _exact_ (the Approve label is the grant: "Approve: Admin on web-1 for 4 h"; no "Approve" alone anywhere); _comparative_ (current grant beside the requested one, with a direction mark and what it returns to); _recorded_ (every request and decision is a log event).
- **Colour and type:** unchanged roles. Amber is spent only on ▲ upgrade (more power than now), root login, "Not granted" and "then no access". Red only on a changed host key, Reject and rejected. Cyan marks temporary access (badge and "in effect" chip), since cyan already means live.
- **Default look avoided:** a bare permission dialog ("Infra Agent wants access. Allow / Deny") that hides what is replaced and what comes after.
- **Ownable element:** the **grant swap**: "Now" (#0a0b0d) → direction mark → "If you approve" (#171a1e), the right side carrying the grant clock it would start and, under a dashed line, "then returns to X". It reuses the approved grant clock, so the ownable element of the whole mockup stays the clock.
- **References (outside the domain):** library hold slips (the item, the borrower, the due date on one slip); a hotel key-card re-encode at the front desk (a new card voids the old one, so the old room and the new are read out side by side); a railway ticket upgrade stub (old class → new class, valid until, then back to the old class).
- **Layout against the template:** matches on purpose the question card (chat) and the Inbox list/detail/footer (git requests). Differs only in the grant swap, the grant-named Approve, and the two-line temporary row on the Tools tab.

**Grant swap, "returns" line.** Shown under "If you approve" where it applies, worded "then returns to <Level> (<its timer>)":

| Grant underneath | What the swap and footer say |
| --- | --- |
| Observe, standing | "Admin for 4 h, then returns to Observe (standing)". |
| None | No "returns" line. Footer: "Observe for 2 h, then no access again." |
| Admin until #412 (a standing layer over it) | "when you revoke it, returns to Admin (until #412), if #412 isn't done by then". |
| Temporary access already running | "Now · temporary" shows it and its own "returns" line; approving replaces it, the grant underneath stays (footer says so). |

**Chat card (4a, 4b).** Only in the session Chief chats with directly. QuestionCard open look: cyan hairline, surface #111316, mono caps head "Waiting on you · Infra Agent asks · Server access". Title = the grant; reason; root (amber) and host-key (red) notices from 1a; the swap; footer with what it does and returns to, how to undo (Tools tab), what happens on no answer, then Reject (red outline) and the solid grant-named Approve. Once decided it folds to one line like an answered question.

| State | What the card shows |
| --- | --- |
| Pending | Form as above. Drawn plain (over observe), with root login (upgrade, card timer), with host key changed (downgrade, standing), over no access (no "returns" line), and with temporary access already running. |
| Rejecting | Optional note box "Note for Infra Agent (optional)", Cancel, Send rejection. |
| Approving | Both buttons held, spinner, "Granting admin on web-1…". |
| Approve failed | Amber line "Not approved: the hub didn't answer. Nothing changed; try again." Buttons back. |
| Approved | ✓ Approved · "You granted admin on web-1 for 4 hours · 3h 58m left · ends 18:36 · then returns to observe, standing · Tools tab". |
| Rejected | ✕ Rejected · keeps its current grant · your note quoted, or "No note". |
| Replaced | ⇄ Replaced · the newer request named, "Go to it". |
| Moved to Inbox | ↗ In your Inbox · "Not answered in 15 min, so Infra Agent went on without it. The request still waits." · Decide in Inbox. |
| Refused at approval | ▲ Not granted (amber edge) · what changed: server deleted; card or plan already done (the grant would end at once); your grant on that server changed since. "Nothing changed" plus a Tools-tab link. |

**Inbox (4c).** A sub-agent's request arrives here at once; a chat request arrives after 15 min unanswered. It is a change request under **Changes**, beside git requests, and **never expires**: it stays until decided or replaced, and approval re-checks the facts. Row: title = the grant; asker and age; "Server access · now <level>" plus ▲ upgrade / ▼ downgrade / ▲ root / ✕ host key marks; decided rows carry Approved / Rejected / Replaced by change N / Not granted. Detail: tags, title, meta (asker, session, dispatcher, "Only you can approve it"; for a moved one "asked at 14:33 in your chat; it moved here at 14:48"), Reason, Access on <server> with the swap and the same notices, a line saying what it returns to and that the agent didn't wait, then the Inbox footer with Reject and the grant-named Approve. Decided states use the Inbox DecisionBlock; Approved says what it returns to. Loading is a skeleton; empty and list error are the Inbox's own.

**Direction mark.** Compares the request with what is in effect now. ▲ upgrade (amber wash): a higher level, or admin for longer than now. ▼ downgrade (neutral): a lower level. = new timer (neutral): same level, another timer. Word plus shape, never colour alone.

**Tools tab switch (4d).** "Can ask for server access" at the top of the Server access group, on by default, applies at once with Undo. On: says nothing is granted until you approve, and "1 waiting · Open". Off: "can't ask; keeps what you grant below", "off since 11:05"; waiting requests are withdrawn, with Undo in the toast. Failed: red line, switch rolls back. **Greyed out** while SSH is off or there are no servers: `aria-disabled`, still focusable, tooltip on hover and focus naming the fix ("Turn on SSH in Settings › Toolchains" / "Add a server in Settings › Toolchains › SSH", linked), and the reason repeated in the description line for touch. It keeps its value and applies again once fixed.

**Tools tab, temporary access (4d).** A server with temporary access takes two lines:
- **Temporary** (on #111316): cyan "temporary" badge, "approved 14:36 · request" link, the level as a read-only "in effect" chip, its clock, the "returns" line, Revoke. Revoke returns the agent to the grant underneath at once, with Undo.
- **↳ underneath** (dashed divider): the normal toggle and timer edit the grant underneath, plus its own Revoke, which sets it to None and leaves the temporary access running ("then no access").
- Drawn: temporary admin over observe (standing); temporary observe over none (no "returns" line); temporary admin whose grant underneath ended at 15:10 (amber "then no access: the grant underneath ended 15:10"; underneath reads "Ended 15:10 (observe, 2 h up) · nothing to return to"). Revoke all ends both.

**Log events (4e).** Same log, newest first. An event row is recessed (rail #0e1013), 36 px, has a dashed "access" tag, a sans sentence across Command and Reason, no exit, and View instead of Show. Marks never shared with command statuses: ◇ requested (cyan), ◆ approved (green, the sentence says what it returns to), ⊘ rejected (red, with the note), ⇄ replaced (dim), ⊗ refused (amber, with the reason). Agent column: the asker for requested and replaced, "You" for decisions. A new "Show: commands and requests / commands only / requests only" filter.

**Phone (4f).** The swap stacks with the arrow turned down; the "returns" line stays under "If you approve". Approve then Reject, full width, 44 px minimum; Approve wraps to two lines (58 px) rather than truncating its grant. The Inbox footer is sticky (112 px). Log events stack like log rows.

**Contrast (new pairs).** On #111316: fg ≈ 15.6:1, prose ≈ 11:1, dim ≈ 6:1, cyan ≈ 10.8:1, red ≈ 5.4:1. On #0a0b0d and #171a1e the same tokens stay above 5.5:1. Approve text #04131a on #4fd1ff ≈ 11:1. Tooltip: fg and cyan link on #1d2126 stay above 9:1. Focus ring 2 px #4fd1ff drawn on the cyan Approve (on #111316), the note box, the switch and the greyed-out switch. Greyed-out switch and title are disabled controls, exempt from contrast minimums; their reason is in full-contrast text.

**Motion.** The waiting dot reuses the QuestionCard wait pulse (ring swell, off under reduced motion). The approving spinner is 1e's. Folding a decided card is instant.

**Open questions**
1. **Your grant changed after the request** (not ruled on): drawn as the pending card refreshing its "Now" live, and refusing only when the change lands between showing and clicking.
2. **Which grant the toggle edits while temporary access runs:** drawn as the grant underneath, with the temporary access read-only (Revoke only). Recommend that, so the toggle always means the agent's own grant.
3. **Requests waiting when SSH is turned off or the last server is deleted:** not drawn. Recommend withdrawing them as the per-agent switch does, with Undo.

## Detached pending

An admin command run with `detached: true` keeps running on the server apart from the hub. Its result is collected later, even after a hub restart or after the grant has ended, and is delivered to the agent. The log row shows ◌ "detached, pending" and a "detached" tag before the command. The open row says: "Running on web-1 apart from the hub. Its result is collected when it ends, even if the hub restarts or Infra Agent's grant has ended by then, and is sent to Infra Agent."

## Motion

| Element | Trigger | What moves | Duration and easing | Frequency | Reduced motion |
| --- | --- | --- | --- | --- | --- |
| Spinner (testing, loading) | A test or request runs | A 12 px ring turns | One turn per 800 ms, linear (a spinner, not moving UI), infinite | A few times a day | Static ring; the words stay |
| Live dot (running command) | A command is running | Opacity 1 → 0.35 → 1 | 1.6 s, ease in and out, while live | Many times a day | Off; the "running" word stays |
| Grant clock ticks | Each minute | A tick goes dark | No transition | Continuous | Same (nothing animates) |
| Timer picker | Click on the timer | The popover appears | 120 ms fade and 4 px drop in, decelerating; 90 ms fade out, accelerating | Many times a day | Fade only |
| Toast | A grant changes | It enters from below | 160 ms, decelerating; 120 ms exit, accelerating | Many times a day | Fade only |
| Row open/close, segments | Click | Nothing | Instant | Many times a day | Same |

## Accessibility and contrast

- Text on #131619 (card): fg #eceef0 ≈ 15:1, prose #c3c8ce ≈ 10.7:1, dim #8b9199 ≈ 6:1, cyan 10.6:1, green 9.3:1, amber 9:1, red 5.3:1. Faint #5d636b is never text.
- Toggle, input and checkbox edges are #8b9199 (≥ 3:1). The red outline of "Confirm new host key" is decorative; the button is found by its text.
- The focus ring is 2 px #4fd1ff with a 2 px offset, drawn on the card, on the amber and red washes, on a toggle segment (inset, so it isn't clipped), on a checkbox and on the timer trigger.
- Phone targets: buttons, inputs and toggle segments 44 px; the switch's whole row toggles; log rows are full-width tap targets.
- No page-level horizontal scroll at 320 or 400 px (checked in headless Chromium). The log table stacks on phone.

## Decisions in force

Chief approved this design with the four recommendations it asked about: keys in Settings › Secrets, grants applying at once, timers counting while SSH is off, and Admin starting a 1-hour timer. The decisions now live in `docs/design/ui-standards.md` › Server access.
