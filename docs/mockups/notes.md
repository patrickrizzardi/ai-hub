# Notes: mockup notes

Mockup: `docs/mockups/notes.html` (plan #14, cards #238 and #239). Use the strip at the top to pick a state, and the Width buttons to see it at 400 px. Every agent, project, note and token count in it is **sample** data.

## User goal

The owner wants to know what his agents carry from one session to the next. He needs to see whether it is still true and what it costs, fix it when it is wrong, and let an agent tidy its own notes without losing control. The common tasks are:

1. Scan every note and spot the ones that need a look (unconfirmed for 90 days).
2. Read, edit, archive or restore a note, or write one for an agent.
3. See which agent is over its always-on budget, and why.
4. Approve or reject that agent's cleanup proposal.

## Design brief

- **Concept:** a ledger of what each agent carries, with the budget drawn as cars on a platform.
- **Mode:** productive. It extends the hub's existing design (`docs/design/ui-standards.md`), so it follows that record. No direction sketches were made, because this is an extension and not a new surface.
- **Adjectives**, each with the decision it drives:
  - *Accountable*: every number traces to notes. The budget strip has one car per note, each row has a "see them" link, and the proposal has a before/after strip.
  - *Quiet*: amber means "needs a look" and nothing else. Relevance is a neutral tag, and only Always is cyan.
  - *Reversible*: archive, never delete. Nothing changes until the owner approves. A conflict keeps what he typed.
- **Colour:** Arc Graphite as it is.
  - Cyan is the one action accent. It also marks Always, as the Library already does, and selection.
  - Amber is the warning status: needs a look, and over budget.
  - Red is used only for errors and refusals; green only for success.
  - The budget strip's cars are three greys that differ in lightness by who shares the note (every agent `#6b7178`, role `#9aa4ae`, own `#d5dbe1`), so the accent is not spent on a chart. Cars past the line are amber, because that is a warning. All are ≥ 3:1 on the work area.
- **Theme:** dark only. The hub is dark-only by its record (Arc Graphite). A light theme is a hub-wide decision, not this screen's.
- **Type:** Geist, with Geist Mono and tabular figures for tokens, ages and versions. Both are house faces. One scale is used throughout: 12 / 13 / 14 (body) / 16 / 18 px. Secondary text is 12 px or more. Token counts are right-aligned.
- **Spacing:** the house 2 px steps (6, 10, 14, 18) that the sibling mockups use, kept for consistency. The record declares no 4/8 scale (see found items in the report).
- **Default look avoided:** a per-agent percentage progress bar, plus a modal editor over a data table.
- **Ownable element:** the **budget strip**. Each always-on note's header is a car as long as its tokens, the white line is the budget, and cars past the line are amber. It shows which notes put an agent over, not only by how much.

### References (outside the product's domain; none supplies more than one part)

1. **Railway formation diagrams** (car lengths drawn against platform length). These gave the budget strip.
2. **ICAO NOTAM format** (each notice carries a scope, where it applies, and a validity window from–until or PERM). These gave the pairing of "Shared with" + "Where" and the Expires column, with "—" / "Never" for no expiry.
3. **Food-service day-dot rotation labels** (the age is on the item, and the oldest gets checked first). These gave the age flag on the row and the default sort, oldest confirmation first.
4. **Word-processor "compare documents" accept/reject per change**. This gave the per-field Yours / Theirs pick in the version conflict.

### Layout against the category template

Without colour and type, this is the default admin template: a filter bar, a data table, and row detail. It **matches on purpose** in two places, because the hub already teaches these patterns: the list + side panel (as in the Inbox and the Library), and the Inbox item for the proposal. It **differs** in four places:

- **Side panel, not a modal.** The list stays in view while editing.
- **The table folds** into two-line rows whenever its own column narrows (the panel is open, or phone width), so the columns never truncate.
- **The strip** replaces a progress bar.
- **"Needs a look"** is a first-class filter, not a sort trick.

## Screens and what they decide

### 1. Notes tab (top-bar section "Notes", after Lessons)

- **Header:** tabs Notes · Budget · How notes work. The Budget tab carries an amber "N over" when any agent is over in any project. "New note" is the one solid action on the page.
- **Over-budget banner** (on the Notes and Budget tabs). It names the first agent over and where, the overage and used / budget, and "and N more". It states that every note still loads. Its action, "Start a cleanup session", is an amber outline button, not a second solid cyan one. Once started, it reads "is reviewing its always-on notes … What it proposes reaches your Inbox" and links to the session.
- **Filters:**
  - Search covers title, Read when and owner.
  - **Agent** select. Once an agent is picked, an **owns / receives** switch appears. "Receives" lists every note that reaches that agent (its own, its roles', every agent's), and with a project picked it also includes global notes.
  - **Project** select: every project, global only, or one project.
  - Status chips **Active / Needs a look / Archived**. Needs a look means unconfirmed for 90+ days (plan #14), and its count is amber.
  - Scope chips **Private / Role / Every agent** and trigger chips **Always / Relevance**. These are multi-select.
- **Columns** (all sortable, with an arrow on the active one; number columns start high to low):
  - Note: the title, with "Read when …" under it.
  - Owner.
  - Shared with: Private, Role · name, or Every agent, with Global or a project under it.
  - Trigger.
  - Tokens:
    - Always: the header tokens, labelled "every session".
    - Relevance: the body tokens, labelled "when picked".
  - Confirmed: an age. At 90 days or more it becomes an amber flag with a clock icon and "unconfirmed".
  - Expires: a date with "in N d". With no expiry it shows "—".
- **Default sort:** Confirmed, oldest first, so the notes that need a look come up first.
- **Archived rows** are dimmed, show why they were archived, and carry an inline Restore.

### 2. Note panel and form

- **Read view:**
  - The title and its Read when line.
  - Tags: trigger, sharing, where, and the unconfirmed flag when it applies.
  - Owner.
  - Tokens. For an Always note this is the header cost, with the body cost noted as read only when needed.
  - Last confirmed, expiry and version.
  - **Reaches N agents**, listed by name.
  - The body rendered as markdown.
  - Footer: Archive (ghost) and Edit (solid).
- **Archived view:** an info banner with the reason, and Restore as the one action.
- **Form** (create and edit share it). It is one column, each field with a visible label above it and its hint below; no placeholder carries a hint.
  - **Agent** (create only; on edit, Owner is read-only).
  - **Title**, with a counter n / 80. Past 80 the counter turns red and adds "N over".
  - **Read when line** (contract: it must start "Read when", 300 characters at most). "Read when" is a fixed prefix inside the field that cannot be deleted, so the rule can't be broken from this form. The counter counts the whole line, those two words included. The hint says so. Text pasted with its own "Read when" loses the duplicate.
  - **Body**: markdown, Write / Preview tabs, an approximate token count.
  - **Shared with**: Only this agent / A role / Every agent. A role is picked from a list of existing roles with agent counts, and no role can be created here.
  - **Where**: Every project / One project, with a project select.
  - **Expires (optional)**: a date, with "archived that day".
  - **Trigger**: Always / Relevance, with one line on what each does.
- **Budget impact box** (Always, or a change of trigger). It says how many tokens the note adds and to how many agents, and names any agent it pushes over. The owner can still save. On an edit that moves a note to Relevance, it shows the saving.
- **Validation:** the counters update as he types. Error messages appear **on submit** only, all at once, each under its field, with an **error summary** at the top linking to each field. Drawn: no agent, a title over 80 ("Shorten it by N…"), and an empty Read when line. A refusal from the hub shows in a red banner, with the error under the field it concerns, and keeps everything typed (drawn: a project that no longer exists).
- **Saved:** a green inline notice in the panel, "Saved as version 3".
- **Unsaved changes:** closing the panel with unsaved changes asks whether to discard them. This is not drawn; it follows the house rule of one save model per form.
- **Archive:** archiving is reversible, so there is no confirm dialog. A green notice with **Undo** appears over the list instead.
- **Version conflict** (the note changed since it was opened):
  - An amber banner names who changed it, when, and the versions (2 → 3), and says nothing typed is lost.
  - For each field **both** sides changed, Yours and Theirs sit side by side with the changed words marked, and the owner picks one with radios. **Yours** is always picked by default (decided, plan #14).
  - Fields only one side changed are listed as kept.
  - The form below shows the result. Actions: **Discard mine**, and **Save as version 4** (solid).

### 3. Budget tab

- **Always-on budget card:**
  - The hub-wide budget is **the hub setting itself**, drawn with the Settings page's own row: Setting · In force · Source · Edit. Edit opens On / Off, the number in tokens, and the allowed range with "Off saves 0, so no agent has an always-on budget", "Still in force", Cancel and Save. A line under it says it is the same setting as Settings › Agent notes and links there.
  - Project overrides, each with Edit and Remove, plus "Add a project override" (sample: ai-hub 500).
  - An invalid value is drawn the way Settings draws one: a red border, "Not saved" in the row, and "Must be a whole number from 1 to 200,000, or Off" under the field.
- **Use by agent card:**
  - A project select, defaulting to the project with the most over-budget agents. It includes "No project", which means global notes only.
  - A legend.
  - One row per agent, sorted by use, high to low. Each row shows the name, the note count with "see them" (which opens the Notes tab filtered to *receives* + that project), the strip, used / budget and a percentage, then its state: "N left", or an amber "Over by N" flag with **Start a cleanup session**. Over rows get an amber wash.
- **Budget use** = the sum of header tokens (title + Read when) of every active Always note the agent receives in that project: its own, its roles', every agent's, global plus that project. Shared notes count in full for each agent that receives them.
- **Over budget:** nothing is dropped. Agents can't add always-on notes past the budget, but the owner can.

### 3a. Settings › Agent notes (foundation build)

The Settings page gains a group, **Agent notes**, with one row: **Always-on note budget**. The value is in tokens, the source is "Stored · Saved here · built-in 2,000" (stored value 400 is sample; built-in default 2,000 and range 1 to 200,000 or 0 = Off are the foundation's), and an **Off** switch saves 0. It is rendered by the existing settings row, collapsed and in edit. The other groups are unchanged and not drawn. A line under the table points to the Notes › Budget tab for project overrides and each agent's use. The Budget tab draws this same row, so either page edits the one setting.

### 4. Inbox item: cleanup proposal (card #239)

- The Inbox list gains a **Notes cleanup** kind chip and filter chip.
- **Item:**
  - Title, from (agent and its session link), age and change count.
  - The session's reason, as a quote.
  - **Facts:**
    - what it asks: 4 notes, 2 of them shared with a role;
    - undo: yes, from Notes;
    - who approves: only the owner;
    - if he doesn't answer: nothing changes and the agent stays over.
  - **Before / After strips** with used / budget.
  - Then each change as a block:
    - **Archive**: the note, its tags and flag.
    - **Merge**: the source notes with their tokens, "becomes one note, and both are archived", then the new note's title, Read when, sharing, trigger and tokens.
    - **Narrow**: a field diff (e.g. Trigger ~~Always~~ → Relevance; scope or project changes are drawn the same way).
  - Each block shows the tokens it saves and the session's one-line why.
  - Changes that touch shared notes say which other agents are affected, and by how much.
- **Actions:** Approve (solid) applies every change at once. **Reject** records the rejection and opens the quick chat with that session. A system line, "You rejected the proposal", is followed by a focused composer.
- **Stale:** a red banner reads "Can't be approved: a note changed since the proposal". Approve is disabled with a reason in its tooltip. The changed note's block gets an amber banner with who changed it, when, and the version. Reject stays.
- **Approved:** a green decision line ("Approved by you, 14:31", what was done, the new use, and "The session was told"), with no actions.

### 5. How notes work

This is a plain explainer:

- what a note holds;
- who gets it;
- Always vs Relevance;
- the budget, and what over budget means;
- confirmation, expiry, archive and conflicts.

It ends with an **optional starter rule** in a copyable block: Copy (with "Copied" feedback) and Open Library, plus how to add it (an always-on rule with the roles that should follow it). The copy assumes the owner has no Library rules. It names no rule, protocol or role he may not have.

### States drawn

| Surface      | States                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Notes list   | default, loading (static skeleton + "Loading notes…"), load failed (red banner + Try again), no notes yet, no match, archived with Undo |
| Note panel   | read, archived, editing, new, new with errors, version conflict, save refused, saved                                                                       |
| Budget       | two agents over, cleanup started (step, elapsed, Open, Stop), invalid value                                                                                |
| Settings     | Agent notes group, editing the budget                                                                                                                      |
| Inbox        | proposal, a note changed since, rejected → chat, approved                                                                    |
| Explainer    | default, copied                                                                                                              |
| Every screen | desktop and 400 px (Width toggle)                                                                                            |

Hover, focus and active states use the house styles: a 2 px cyan focus ring, a raised row fill with a cyan left edge for the selection, and a lighter button on hover. Disabled is drawn on Approve when stale. A loading state on Approve, Save and Start ("Approving…", "Saving…", "Starting…") is not drawn: it follows the house pattern of the button saying what is happening, with the fields held.

### Phone (400 px)

- The top-bar nav scrolls sideways.
- The tabs fill the width.
- Banner buttons go full width at 40 px.
- Table rows fold into title / Read when / one meta line.
- The note panel replaces the list, with a "‹ Notes" back button and its actions pinned to the bottom at 40 px.
- Budget rows stack: name and use, then the strip, then a full-width action.
- The Inbox shows the list and the item in turns, as it does today, with the actions pinned.

## For the builder

- **Container queries:** the table folds at **list container ≤ 900 px**, not at viewport width, because the panel narrows it on desktop. Phone rules key off **app width ≤ 640 px**.
- **Tokens column semantics:** see screen 1. Use the same numbers the budget uses.
- **Strip:**
  - Cars run in the order every agent → role → own, oldest confirmation first within each group.
  - Each car's width is proportional to its tokens, on a scale of max(budget, highest use) × 1.08.
  - The cumulative total past the budget turns a car amber.
  - Each car has a tooltip (title, tokens, sharing).
  - The strip as a whole has an `aria-label` ("N always-on notes, used of budget tokens").
- **Relevance tag tone:** neutral, which differs from the Library's amber Relevance. See open question 5.
- **Input borders:** `#6b7178` (3.7:1 on the work area). The sibling mockups' 14 % white borders fall below 3:1.

## Open questions

1. **Nav placement** (open, for Chief). Notes is drawn as a top-bar section after Lessons, which makes 10 items (the nav already scrolls on phone). The alternative is a fourth kind in the Library sidebar. Default: top bar after Lessons.

## Decided (plan #14 and the foundation)

- **One budget for every agent:** one hub-wide number with per-project overrides, no per-agent override.
- **The owner over budget:** he can save an always-on note that pushes agents over, after a warning; only agents' create is refused.
- **Restore and confirmation:** a restore does not refresh "last confirmed".
- **Relevance colour:** neutral in Notes; amber stays "needs a look".
- **Reject:** records the rejection, then opens the quick chat with the session.
- **Conflict defaults:** always Yours.
- **Needs a look:** unconfirmed for 90 days only; expiry shows in its own column, not flagged.
- **One cleanup session per agent per project at a time:** the button becomes "Cleanup session running · Open".
- **Off:** saves 0, meaning no limit.
- **Range and default:** 1 to 200,000 tokens, or 0 = Off; built-in default 2,000.

## Not in this plan

- Bulk archive and restore (row checkboxes, select-all, selection bar). Removed from the mockup.

## Found items

- The Library shows Relevance in amber, which elsewhere means "warning". Changing it to match Notes is outside plan #14.
