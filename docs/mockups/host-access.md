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

## Open questions for Chief

1. **Where the key entry lives (besides Toolchains › SSH).** The mockup uses Settings › Secrets, as a "Server access" group in "Held by the hub". The alternative is a project's Credentials tab, but keys are per user and per server, not per project. **Recommendation: Settings › Secrets.**
2. **Grants apply at once, not with Save agent.** The rest of the Tools tab stages changes until Save. Server access applies on click, with Undo, because Chief asked for easy switching and a grant is live access rather than agent definition. **Recommendation: apply at once.**
3. **Timers while SSH is off.** Drawn: timers keep counting, so a grant never outlives the time given. The alternative is to pause them. **Recommendation: keep counting.**
4. **Admin defaults to a 1-hour timer.** This is not in the card, but it keeps "Admin" from silently becoming standing root access. A standing admin grant stays possible, marked amber. **Recommendation: yes.**

## After approval

Carry these into `docs/design/ui-standards.md`:

- per-user settings sit under a "Yours only" divider, with a dashed "yours only" tag;
- the three-segment access toggle that applies at once, with Undo;
- the grant clock (time left plus absolute end, ticks, amber under 15 min);
- the level and status glyph sets;
- host-key confirm and changed-key block;
- the server key set in the server's own dialog in Toolchains › SSH, and in Secrets, through one API;
- a timed grant ends to None.
