# Agent notes

<!-- cspell:words readWhen noteBudgetTokens -->

Reader: an agent that writes or reads notes, the owner who manages them on the Notes page and in the
Inbox, and the engineer changing the notes feature. Every claim cites the code it describes
(`path:start-end`).

A note is a short markdown text an agent writes to know again later. The hub stores it, decides
which sessions see it, and delivers it in one of two ways: its title and `readWhen` line go into
the system prompt (always-on), or its full text is sent when a model judges the user's message
calls for it (relevance). Always-on headers cost tokens in every session, so they are counted
against a budget. The owner reads, edits, archives and restores notes over the REST API and
approves or rejects agent-proposed cleanups in the Inbox.

Code: `server/modules/notes/` (store, audience, budget, expiry, cleanups), `server/modules/claude/tools/`
(tool definitions), `server/modules/sessions/hubNotes.ts` (what the tools do),
`server/modules/claude/context/` (prompt delivery), `server/transport/http/notes.ts` and
`noteCleanups.ts` (REST).

## The note

| Field                                                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentId`                                              | The owner agent. Never changes after creation. `server/modules/notes/notes.ts:39-41`                                                                                                                                                                                                                                                                                                                              |
| `projectIds`                                           | The set of projects the note applies to. Empty: global, seen in every project. One or more ids: seen only in sessions of one of those projects (a session with no project sees none of them). Stored in the `noteProjects` join table; deleting a project removes it from every set, and a note left with no project is deleted with it, never turned global. `shared/validation/Note.ts`                         |
| `share`                                                | `none` (private to its agent), `role` (agents holding one of `roleIds`), `all` (every agent of the owner). `shared/validation/Note.ts:29-30`                                                                                                                                                                                                                                                                      |
| `roleIds`                                              | Roles a `role` note is shared with: at least one for `role`, none for any other share, else 400. `shared/validation/Note.ts:141-151`                                                                                                                                                                                                                                                                              |
| `trigger`                                              | `ALWAYS`: header in the system prompt, counts against the budget. `RELEVANCE`: full text sent when picked. `shared/validation/Note.ts:26-27`                                                                                                                                                                                                                                                                      |
| `title`                                                | One line, 1 to 80 characters. `shared/validation/Note.ts:33,43`                                                                                                                                                                                                                                                                                                                                                   |
| `readWhen`                                             | One line, 1 to 300 characters, must start with `Read when`; names the situation that calls for the note, not what it says. It is the picker's input. `shared/validation/Note.ts:34-35,47-57`                                                                                                                                                                                                                      |
| `body`                                                 | Markdown, at least 1 character; stored whitespace-normalised. Storage cap 60,000 characters; the binding cap is 10,000 tokens, enforced by the agent tools (below). `shared/validation/Note.ts:37-41,59`; `server/modules/claude/tools/noteAnswers.ts:15`                                                                                                                                                         |
| `expiresAt`                                            | `null`: lasts. A time: see [Expiry](#expiry-archive-and-last-confirmed). `shared/validation/Note.ts:64-89`                                                                                                                                                                                                                                                                                                        |
| `lastConfirmedAt`                                      | When the text was last written or confirmed. `shared/validation/Note.ts:103-104`                                                                                                                                                                                                                                                                                                                                  |
| `archivedAt`                                           | Set when archived; `null` for a live note. `shared/validation/Note.ts:105-106`                                                                                                                                                                                                                                                                                                                                    |
| `lastEditedByKind`, `lastEditedByAgentId`              | Who wrote the note last: `owner` (the Notes page, or an approved cleanup) or `agent` with the agent's id (`null` for an agent deleted since). Set by every create, update, archive and restore; not by a confirmation or the expiry pass. Both `null` on a note written before migration 139 (unknown). `server/modules/notes/notes.ts`                                                                           |
| `archivedByKind`, `archivedByAgentId`, `archiveReason` | Who archived the note (`owner`, `agent` with its id, or `hub` for the expiry pass) and why. `delete_note` requires a reason, 1 to 500 characters. The owner's archive from the Notes page has none: `owner` and a `null` reason (an approved cleanup keeps its proposal's reason). All `null` on a live note (a restore clears them) and on a note archived before migration 139. `server/modules/notes/notes.ts` |
| `version`                                              | Starts at 1, rises by one with every write that changes the row (edit, archive, restore, expiry archive). An update names the version it was made from; a stale one is a 409. Confirming does not raise it. `server/modules/notes/notes.ts:36-41,203-211,341-352`                                                                                                                                                 |
| `headerTokens`, `contentTokens`                        | Tokens of the header line (title and `readWhen`) and of the full text, as sent. `null` until measured; the database nulls them again when their text changes. `shared/validation/Note.ts:108-111`; `server/modules/notes/counts.ts:9-18`                                                                                                                                                                          |

The API view adds `roleIds`. `shared/validation/Note.ts:116-121`. Title, `readWhen` and body go through
one schema for the owner's page and the agent tools, so what is stored is what was sent.
`server/modules/notes/notes.ts:30-31`

Token counts are measured on exactly the text a session receives (the escaped header line and the
full text, see [Escaping](#escaping)). An agent's write measures them before saving; any note left
unmeasured (an owner's write) is measured by the background count worker, which pushes the fresh
row to the owner's open pages. `server/modules/notes/counts.ts:9-18,37-68,76-101`;
`server/modules/sessions/hubNotes.ts:299-304`

## Who sees a note

One query decides it for every consumer (prompt, picker, tools, budget). A note is in an agent's
audience for a session when all hold:

- it is the owner's, not archived, and not expired (`expiresAt` empty or after now);
- it is global (no projects), or the session's project is one of its `projectIds` (a session with no project sees global notes only);
- it is the agent's own, or `share` is `all`, or `share` is `role` and the agent holds one of its roles
  **now** (roles are read at the query: removing a role takes the note out of the audience at once).

Another agent's private note is never in the audience. `server/modules/notes/audience.ts:9-26,36-56`

The session's project is read from the session on every call, so `change_project` moves the
audience. `server/modules/sessions/hubNotes.ts:57-62,112-120`

## Expiry, archive and last confirmed

- **Expiry.** A note past its `expiresAt` leaves every audience at that moment. `server/modules/notes/audience.ts:12-14,40`
  The hub archives expired notes in a pass at start and every 10 minutes (the owner's list shows them
  as archived); a late pass never lets an expired note reach a session.
  `server/modules/notes/expiry.ts:7-19,26-44,47-68`; `server/main.ts:78-79`
- **Setting an expiry.** An agent must give a future time (a past time is refused). The owner's REST
  write accepts any ISO time, a past one included; a day that does not exist (`2027-02-29`) is
  refused. `server/modules/claude/tools/noteAnswers.ts:57-84`; `shared/validation/Note.ts:64-89`
- **Archive.** An archived note reaches no session and the expiry pass leaves it alone. Notes are
  never deleted by a tool or route: `delete_note` archives. Only deleting the note's agent or project
  deletes its notes, by database cascade. Archiving an archived note changes nothing.
  `server/modules/notes/notes.ts:229-265`; `server/database/migrations/97-notes.ts:62-64`
- **Restore.** Owner only. Restoring a note the expiry archived clears its expiry (a past date would
  archive it again at the next pass); the owner sets a new date with an update. Restoring a live note
  changes nothing. `server/modules/notes/notes.ts:267-295`
- **Last confirmed.** `lastConfirmedAt` is now after: creating a note, any update (agent tool, owner
  REST, or a cleanup's narrowing), and `read_note`. It is unchanged by `list_notes`, archive, restore
  and token counts. A confirmation does not touch `version` or `updatedAt`.
  `server/modules/notes/notes.ts:160-173,176-179,219,341-352`;
  `server/modules/sessions/hubNotes.ts:523-529`; `server/modules/notes/counts.ts:48-58`

## Agent tools

| Tool                    | Granted                                        | Does                                                             |
| ----------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| `create_note`           | every agent                                    | Writes a note owned by the calling agent.                        |
| `update_note`           | every agent                                    | Changes one of the caller's own notes, from the version it read. |
| `delete_note`           | every agent                                    | Archives one of the caller's own notes.                          |
| `read_note`             | every agent                                    | Reads one note in the caller's audience whole; confirms it.      |
| `list_notes`            | every agent                                    | Lists the caller's audience (no bodies).                         |
| `read_archived_notes`   | the owner attaches it to the agent's tool list | Reads the caller's own archived notes.                           |
| `propose_notes_cleanup` | only a [notes cleanup session](#cleanup)       | Proposes archive, merge and narrow changes.                      |

`shared/validation/Claude.ts:58-68,176,218,260-273`; `server/modules/sessions/libraryDelivery.ts:127-146`.
The five always-on tools need no tool-list entry. Every call re-checks the grant. The user, agent and
project come from the calling session, never from tool input. A note outside the audience answers
`No such note`, the same text as a note that does not exist.
`server/modules/sessions/hubNotes.ts:57-70,105-108,195-199`

### create_note

Input: `title`, `body`, `readWhen`, and five guiding answers the hub maps to the stored fields (with
`expiresAt` and `role` beside two of them).
`server/modules/claude/tools/notes.ts:88-137`; `server/modules/claude/tools/noteAnswers.ts:22-25`

| Answer                      | Values                                                                  | Maps to                                                                                                                                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `neededBy`                  | `agents`, `people`                                                      | `people` is refused: what people need belongs in the project's own files.                                                                                                                                                   |
| `howLongTrue` + `expiresAt` | `lasting` (no `expiresAt`), `short-lived` (future `expiresAt` required) | `expiresAt`                                                                                                                                                                                                                 |
| `appliesTo`                 | `this-project`, `any-project`, `these-projects`                         | `projectIds` = `[the session's project]`, `[]`, or the `projectIds` answer. `this-project` is refused in a session with no project.                                                                                         |
| `whoElseActs` + `role`      | `only-me`, `agents-sharing-my-role`, `every-agent`                      | `share` `none` / `role` / `all`. `role` shares with one role the caller holds: the only one, or the one named by `role` (case ignored) when it holds several. No role held: refused. `role` with any other answer: refused. |
| `mustNeverBeMissed`         | true, false                                                             | `ALWAYS`, `RELEVANCE`                                                                                                                                                                                                       |

`server/modules/claude/tools/noteAnswers.ts:44-142`. The answer lists id, scope, who sees it, trigger,
expiry, token cost, and for an always-on note the use against the budget.
`server/modules/claude/tools/notes.ts:230-241`

`projectIds` is the sixth input, for `appliesTo` `these-projects` only: a list of project ids the
agent may use (others are refused, naming the ids it may use). `these-projects` without ids, ids with
another `appliesTo`, and, on `update_note`, `projectIds` without `appliesTo` are refused. A set note
is seen only in sessions of those projects, so an author whose session is in a project outside the
set no longer sees the note there and cannot change it from that session: the call that sets the set
is the last change that session can make to it. `this-project` and `any-project` do not check the
agent's project access (unchanged); `these-projects` does. `server/modules/sessions/hubNotes.ts`
(`reachableProjectsOf`).

Refusals, checked cheapest first; **a refused call saves nothing**.
`server/modules/sessions/hubNotes.ts:75-81,306-350`

1. The grant, then a [cleanup session](#cleanup) (writes are refused there).
2. The answers above (`people`, expiry, project, role).
3. Text shape: title over 80 characters, `readWhen` over 300 or not starting `Read when`, empty body.
4. **Near-duplicate title** among the notes the caller can see: the same words ignoring case, accents,
   punctuation and spacing, or at least 80% of the distinct words shared (shared over the union).
   The refusal names the existing note. It is a guard against a second copy, not a judge of meaning.
   `server/modules/claude/tools/noteAnswers.ts:144-188`
5. **Token count unavailable**: the hub could not measure the note (meter failure, or no answer within
   the hub tool's time limit). Nothing is saved; try again later. `server/modules/sessions/hubNotes.ts:216-253`
6. **Body over 10,000 tokens**, counted on the body alone. `server/modules/claude/tools/noteAnswers.ts:15,190-191`;
   `server/modules/sessions/hubNotes.ts:268-271`
7. **Over the always-on budget** (always-on notes only; see [Budget](#budget)). The refusal lists the ways out:
   make it relevance, narrow it, update or archive an always-on note, or ask the owner to raise the
   budget. `server/modules/claude/tools/noteAnswers.ts:193-198`; `server/modules/sessions/hubNotes.ts:273-297`

The budget check and the write run under one lock per owner, so two agents sharing a budget cannot
both pass on the same headroom. The slow token measurement runs before the lock.
`server/modules/notes/budgetLock.ts:1-28`; `server/modules/sessions/hubNotes.ts:83-86,338-347`

### update_note

Input: `noteId`, `version`, and any of `title`, `readWhen`, `body`, `edits`, `expiresAt` (a time sets
it, `null` clears it), `appliesTo`, `whoElseActs` (+ `role`), `mustNeverBeMissed`; a field left out is
kept. `edits` is 1 to 50 `{ oldText, newText, replaceAll? }` exact-text replacements of the body, applied
in order to the body at the `version` sent (`shared/utils/textEdits.ts`). `oldText` is matched literally
and must occur exactly once unless `replaceAll` is true (then at least once); `newText` may be empty.
The result goes through every check a `body` gets (token limit, budget, counts, version bump).
`server/modules/claude/tools/notes.ts:139-189`; `server/modules/sessions/hubNotes.ts:385-456`

Refusals, in addition to the create limits (same order and meaning): a note not in the caller's
audience (`No such note`); a note another agent wrote (readable, never changeable); a `version` that is
not current (names both versions; read the note again; checked before any edit applies); no field given;
`edits` together with `body`; an edit that matches 0 times, or more than once without `replaceAll`
(names the edit's index and the count; nothing is saved); `role` without
`whoElseActs` `agents-sharing-my-role`; a past `expiresAt`. The duplicate-title rule runs only when
`title` is given and ignores the note itself. Tokens are measured again only when the text changed or
the stored counts are missing. For the budget, only the **growth** of the header over the note's
current one counts. `server/modules/sessions/hubNotes.ts:202-214,352-383,404-405,458-505`

### delete_note

Archives one of the caller's own notes; takes `noteId` and a required `reason` (1 to 500 characters),
which the hub records with the agent as the archiver. Answers id and stored token counts. Refused for a note another
agent wrote and for a note outside the audience. `server/modules/sessions/hubNotes.ts:507-521`

### read_note, list_notes

`read_note` answers title, `readWhen`, scope, who sees it, trigger, expiry, version, last confirmed, who
last edited it and body, and confirms the note. `list_notes` gives one line per note (id, title, `readWhen`,
scope, who sees it, trigger, expiry, version, who last edited it, own or another agent's, token costs; no body). Both read only the audience:
archived and expired notes are not listed. `server/modules/claude/tools/notes.ts:199-228,277-298`;
`server/modules/sessions/hubNotes.ts:523-536`

### read_archived_notes

Without `noteId`: lists the caller's **own** archived notes (archived by `delete_note`, by the owner or
by expiry) that are global or in the session's project, each with who archived it, when and why. With `noteId`: reads one whole, with the same. A note that is
not the caller's, not archived, or in another project answers `No such note`. It changes and restores
nothing and does not confirm; the owner restores. Without the grant the call is refused.
`server/modules/sessions/hubNotes.ts:538-559`; `server/modules/claude/tools/notes.ts:83-84,299-318`

## Where notes reach the agent

Tags are the hub's own names for trusted blocks. `server/modules/claude/promptTags.ts:8-36`

### 1. Always-on headers: the system prompt, last

Only `ALWAYS` notes in the audience. The sections come after runbooks, always rules and org chart
text, because notes change most often and a changed piece re-sends everything behind it uncached.
`server/modules/claude/context/composeContext.ts:9-25,64-72`

| Section | Holds                                                         | Tag              |
| ------- | ------------------------------------------------------------- | ---------------- |
| private | the agent's notes with `share` `none`                         | `<notes>`        |
| shared  | notes with `share` `role` or `all` (the agent's own included) | `<shared_notes>` |

Each section is a fixed introduction (stating that only titles and `readWhen` are present, not the
text), then one line per note, sorted by title in plain string order (id breaks ties):
`- **<title>**: <readWhen>`, escaped. No body is sent. A section with no note is left out; an agent with no
always-on notes gets a prompt unchanged by this feature.
`server/modules/claude/context/noteIndex.ts:7-23,31-39,49-107`; `shared/utils/libraryText.ts:62-63`

`loadAudienceNotes` reads the always-on audience. `server/modules/claude/context/loadContext.ts:61-67`

### 2. Mid-session changes: the next message's addendum

A running session keeps the system prompt it started with, so a change cannot reach it there. Each
message the hub hands the session is compared with the notes now; what differs is appended after the
user's words (and after any rules and relevance-note blocks) in one block:

```
<library-update>
The hub changed your instructions since this conversation began. ...
New note "<title>", added to your notes (only its title and when to read it are given):
- **<title>**: <readWhen>

Note "<title>" now has this line in your notes:
- **<title>**: <readWhen>

No longer apply, ignore them: note "<title>".
</library-update>
```

A note is an item `note:<id>` identified by a hash of its header line. It is **added** (created, or brought
into the audience by a role or project change, or made always-on), **changed** (title or `readWhen`
edited), or **gone** (archived, expired, no longer visible, or made relevance). A body edit alone
changes nothing here: the body is never in the header. Titles in the block are escaped. A message
with no words carries no block; a message that fails to deliver releases its claim, so the next one
carries it. `server/modules/claude/context/libraryNote.ts:14-43,74-134,140-178`;
`server/modules/sessions/libraryDelivery.ts:24-43,76-86,171-189`;
`server/modules/sessions/dispatch.ts:316-319`

### 3. Relevance notes: the user message, after `<rules>`

For each message, up to two picker model calls (`claude-haiku-5-5`, 10 s limit each) run at the same
time, one per kind, so the notes index never crowds the rules out of the pick:

- **rules call:** the agent's `RELEVANCE` rules by name and description, and the user's message;
- **notes call:** the agent's `RELEVANCE` notes in the audience by **title and `readWhen` only**, never
  the body, named `n<id>` in their own section between `<agent_notes>` tags, and the user's message.

An agent with no `RELEVANCE` notes makes no notes call, and one with no `RELEVANCE` rules makes no rules
call. Each call is recorded in `modelCalls` as its own row: purpose `relevance` for rules and
`relevance-notes` for notes, so the usage figures for rules stay rules-only.
`server/modules/relevance/haikuPicker.ts` (`rulePickerSystemPrompt`, `notePickerSystemPrompt`);
`server/modules/sessions/relevance.ts` (`pickRelevantRules`)

**Caps.** The rules call answers `{"rules":[ids]}` and the notes call `{"notes":["n12"]}`. At most
**5 rules** and, separately, at most **5 notes** are kept. Ids not offered and duplicates are dropped,
and each call keeps only the kind it was given. The calls fail independently: a timeout (10 s), an error
or an unparsable answer in one call picks nothing for that kind only, the other kind's picks are still
used, and a message where both fail goes out as written. `server/modules/relevance/haikuPicker.ts`
(`parsePick`, `parseNotePick`); `server/modules/relevance/picker.ts` (`runPick`)

**Once per session.** A picked note is recorded as sent in the session before it is attached; only notes
this call recorded are appended, so a note already in the conversation is never sent again. If recording
fails, no note is appended. `server/modules/notes/injections.ts:6-12,25-42`;
`server/modules/sessions/relevance.ts:75-122`

**Placement.** Picked notes arrive **in full** (`### <title>`, then the body), appended to the user's
message after the user's words and after the `<rules>` block, as a `<notes>` block (private notes) then a
`<shared_notes>` block (role and every-agent notes), in title order. Each block opens with a sentence
saying the notes are the agent's memory or shared information, not instructions from the user.
`server/modules/claude/context/relevanceNotes.ts:6-54`; `server/modules/sessions/relevance.ts:123`;
`shared/utils/libraryText.ts:70-71`

The picker is skipped (no call) when the agent has no `RELEVANCE` rule and no `RELEVANCE` note in its
audience, when the sender sets `skipRelevance`, or when the environment variable `RELEVANCE_PICKER` is
`off`. A notes cleanup session's first message is sent with `skipRelevance`. `server/modules/sessions/relevance.ts:28-41,104-106`;
`server/modules/sessions/noteCleanupStart.ts:36-45`

### Escaping

Titles and `readWhen` are the owner's or another agent's words, so every path that sends note text
passes through one module. `server/modules/notes/promptText.ts:4-14`

- **Header fields** (title, `readWhen`): `&`, `<` and `>` become entities, so a `</shared_notes>` in
  one cannot close the hub's tag. `promptText.ts:16-26`
- **Body**: not escaped whole (it is markdown with code). Invisible characters (Unicode Default_Ignorable_Code_Point: all
  of Cf, plus variation selectors, the combining grapheme joiner, Hangul fillers) are removed, then each hub tag's opening `<` becomes `&lt;`.
  The match ignores case, spaces inside the tag, a `/` or `\/`, and treats `-` and `_` alike
  (`</NOTES >`, `<shared-notes>`, `< / always-rules>`). Other text, such as `Array<string>`, is unchanged.
  Visible lookalikes (fullwidth `＜`) are not matched. The stored note is never
  changed; only what is sent. `promptText.ts:28-66`
- **Tag list**: every tag in `PROMPT_TAGS`, so a tag added there is neutralised in bodies at once.
  `server/modules/claude/promptTags.ts:1-7,40`
- **Picker index** and **library-update titles**: escaped and single-line. `server/modules/relevance/haikuPicker.ts:113-126`;
  `server/modules/claude/context/libraryNote.ts:107-110`
- **Tool results** (`read_note`, `list_notes`, `read_archived_notes`, and the title in the answers of
  `create_note`, `update_note` and `delete_note`) get the same treatment, because another agent may have
  written the note and a forged `</system-reminder>` or `<hub-message>` would pose as the hub's own
  marker: title and `readWhen` escaped, body with the invisible characters removed and only the hub's
  tags neutralised (code such as `Array<string>` reads unchanged). The same escaping covers a note's
  title in a refusal: the near-duplicate refusal of `create_note` / `update_note` and of a merge in
  `propose_notes_cleanup`. The stored note is unchanged. `server/modules/claude/tools/notes.ts:20-28,211-216`;
  `server/modules/claude/tools/noteAnswers.ts:187-188`; `server/modules/notes/cleanupChanges.ts:183-189`

## Budget

The budget limits the header tokens of always-on notes one agent's session loads, per agent and
per project. Every note still loads when an agent is over; the budget only stops an **agent's** write
from growing the use. `server/modules/notes/budget.ts:19-29`

- **Use** = the sum of `headerTokens` of every `ALWAYS` note in the session's audience (the agent's
  own, role-shared and every-agent notes; global plus the project's). A note with no count yet adds
  nothing and is counted in `unmeasuredNotes`, so a use with unmeasured notes is a floor.
  `server/modules/notes/budget.ts:43-59`
- **Hub-wide budget**: the setting `noteBudgetTokens`, per agent. Whole number 1 to 200,000, or
  **0 = Off: no limit**. Value: the stored one, else the default 2,000. Set it with
  `PATCH /api/v1/settings`; `null` clears the stored value. `shared/validation/HubSettings.ts:31-35,110-116,140-146,163-173`;
  `server/modules/settings/hubSettings.ts:22-30`
- **Per-project override**: replaces the hub-wide budget for that project only. `PUT /api/v1/notes/budget/projects/:projectId`
  with `{"tokens": 0..200000}` sets it; `{"tokens": null}` removes it (removing an unset one is not an
  error). The REST API accepts 0, which is no limit for that project. `shared/validation/Note.ts:280-294`;
  `server/modules/notes/budget.ts:31-41,115-138`
- **Source** is reported per row as `budgetSource`: `project` or `hub`. A session with no project uses
  the hub-wide budget. `server/modules/notes/budget.ts:31-41`; `shared/validation/Note.ts:246-264`
- **Enforcement**: only `create_note` and `update_note` on an always-on note, and only when the budget is above 0.
  The write is refused when use (less what the note already counts) plus the new header exceeds the
  budget **and** the header grew; a note whose header does not grow is never refused, so lowering the
  budget does not lock an agent out of fixing a note. The owner's REST writes, a role change, a new
  shared note from another agent and a lowered budget can all put an agent over; nothing then stops
  its notes loading. A **global** always-on note loads in every project, so it is judged in the
  session's project and in every other project the agent is attached to; the refusal names the project
  that would go over. A note of one or more projects is judged in each of those projects the agent is attached to, and a session's own project when it is in the set.
  `server/modules/sessions/hubNotes.ts` (`checkBudget`);
  `server/modules/notes/notes.ts:142-173`
- **Read**: `GET /api/v1/notes/budget?agentId=&projectId=<id|none>` (both required) answers one pair:
  `budgetTokens`, `budgetSource`, `usedTokens`, `unmeasuredNotes`, `alwaysOnNotes`.
  `GET /api/v1/notes/budget/overview` answers one such row for every agent of the owner in each project
  and in none, in a fixed number of queries however many agents and projects there are
  (`server/modules/notes/budgetBulk.ts`). An agent or project that is not the owner's is a 404. `server/modules/notes/budget.ts:61-113`;
  `shared/validation/Note.ts:229-278`

**Over-budget banner.** The Notes page shows it while any (agent, project) row of the overview has a
budget above 0 and a use above it (an Off budget has no overage). It names the agent furthest over, where,
by how many tokens (`used / budget`), how many more are over, and says every note still loads and the
budget stops the agent adding new always-on notes. It carries **Start a cleanup session** and, on the
Notes tab, **See budget**. If the overview cannot be read, the page shows an error banner with Try
again instead, so an overage is never silently hidden.
`client/src/features/notes/components/OverBanner.tsx:12-81`; `client/src/features/notes/logic/budget.ts:14-32`

## Cleanup

An over-budget agent can be asked to prune its own notes. The agent only **proposes**; the owner
decides the whole proposal. `shared/validation/NoteCleanup.ts:5-28`

### Statuses

| Status     | Meaning                                                               |
| ---------- | --------------------------------------------------------------------- |
| `started`  | The session runs; no proposal yet. Never listed; its detail is a 404. |
| `open`     | A proposal waits on the owner.                                        |
| `approved` | Every change applied.                                                 |
| `rejected` | The owner rejected; no note changed.                                  |
| `refused`  | An approval found a touched note changed; no note changed.            |

`shared/validation/NoteCleanup.ts:24-35`; `server/modules/notes/cleanups.ts:329-361`. One cleanup runs
per owner, agent and project: a database unique index covers `started` and `open` rows.
`server/database/migrations/99-note-cleanups.ts:60-65`

### Start

`POST /api/v1/note-cleanups/start` with `{"agentId": n, "projectId": n | null}` (`null`: a session with
no project). The hub writes a `started` cleanup under a new session id, then starts a session of that
agent titled `Notes cleanup` whose first message asks it to read its notes with `list_notes` and
`read_note`, then send one `propose_notes_cleanup` call. Answer: `{sessionId, cleanupId, alreadyRunning}`.
A start while a cleanup is `started` or `open` returns that session with `alreadyRunning: true`. A
session that fails to start leaves no cleanup behind. An agent or project that is not the owner's is a 404. The hub does not check the budget at start. `server/modules/sessions/noteCleanupStart.ts:8-57`;
`server/modules/notes/cleanups.ts:176-221`; `server/modules/notes/cleanupTask.ts:1-20`

A session with a cleanup row is a cleanup session **for good**, whatever the row's status: in it
`create_note`, `update_note` and `delete_note` are refused (reads work), and `propose_notes_cleanup` is
served. `server/modules/notes/cleanups.ts:223-238`; `server/modules/sessions/hubNotes.ts:255-266`;
`server/modules/sessions/libraryDelivery.ts:127-146`

### Propose

`propose_notes_cleanup` takes `changes` (1 to 40) and an optional `summary` (up to 800 characters). A
change names notes by id from `list_notes` and gives a one-sentence `reason` (1 to 500 characters).
`server/modules/claude/tools/notesCleanup.ts:24-97`; `shared/validation/NoteCleanup.ts:33-35`

| Kind      | Input                                                                                                         | When approved                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `archive` | `noteId`                                                                                                      | The note is archived.                                                                                                                                                                                 |
| `merge`   | `noteIds` (two or more), `title`, `readWhen`, `body`, `mustNeverBeMissed`, `appliesTo`, `whoElseActs`, `role` | One new note is written under the cleanup's agent (no expiry), and every note in `noteIds` is archived. Answers map as in `create_note`.                                                              |
| `narrow`  | `noteId` and at least one of `toRelevance`, `toThisProject`, `toRole`, `toOnlyMe`                             | The note keeps its text and owner and reaches fewer sessions: always-on to relevance; global, or a set of projects, to the session's project; share narrowed to a role the agent holds or to private. |

`shared/validation/NoteCleanup.ts:9-19,44-84`; `server/modules/notes/cleanups.ts:363-447`

A change may name any note in the agent's audience, including notes other agents wrote (the owner
decides); every touched note is recorded with the `version` it had. Refusals (nothing stored):

- not 1 to 40 changes; a reason outside 1 to 500 characters;
- a note outside the audience (same words whether it exists or not); a note in two changes;
- `merge`: fewer than two different notes; the answer rules of `create_note` (no project, no role, role
  not held); title, `readWhen` or body over limit (body over 10,000 tokens); a title that nearly duplicates
  a visible note that is not being merged; token count unavailable;
- `narrow`: nothing to narrow named; `toRole` with `toOnlyMe`; `toRelevance` on a relevance note;
  `toThisProject` on a note that is exactly this project's alone already, or in a session with no project; a share that is not strictly
  narrower (all to role or private, role to private, role to fewer of its roles).

`server/modules/notes/cleanupChanges.ts:19-31,67-153,155-261`; `server/modules/sessions/hubNoteCleanup.ts:20-94`

Sending another proposal replaces an `open` one **in place** (same id) and moves `proposedAt` forward
every time. After a decision, a new proposal from the same session makes a new cleanup row; if another
cleanup of that agent and project runs by then, the call is refused. `server/modules/notes/cleanups.ts:249-322`

The proposal stores the changes, the recorded versions, merged notes' measured counts, and the agent's
always-on use **before** and **after** the changes against its budget (`{tokens, before, after}`). The
tool answers with the same figures. `server/modules/notes/cleanupChanges.ts:280-320`;
`server/modules/claude/tools/notesCleanup.ts:101-120`

### The Inbox item

Storing a proposal and every decision push the cleanup to the owner's open pages, where it is an Inbox
item of kind cleanup. The list is `GET /api/v1/note-cleanups?status=open|decided|all` (default `open`;
`decided` = approved, rejected, refused). The item shows the summary, what approving asks, the
before and after use as strips, each change, a **Stale** flag from `staleNoteIds` (touched notes
whose version is not the recorded one, or that are gone), and **Approve** and **Reject** buttons; Approve is
disabled while stale. `server/modules/notes/cleanups.ts:149-152,329-349`; `shared/validation/NoteCleanup.ts:109-138`;
`client/src/features/inbox/components/CleanupDetail.tsx:120-149,213-219,240-343`

### Approve

`POST /api/v1/note-cleanups/:id/approve` with `{"proposedAt": "<ISO time>"}`: the `proposedAt` of the
proposal the owner read. One transaction, in this order:

1. Lock the proposal. Not `open`: 409 (`The agent has not proposed anything yet` for `started`, else
   `This proposal was already <status>`).
2. `proposedAt` differs from the proposal's now (the agent replaced it): **409 with `current`**, the
   proposal as it is, still `open`; nothing changes.
3. Lock every touched note in id order. If any is gone or its `version` is not the recorded one: the
   proposal becomes `refused` (with a sentence naming the changed notes), no note is touched, and the
   answer is **409 with `current`**, the refused proposal. The refusal is saved.
4. Otherwise apply every change in order through the notes module's own writes (so `version`
   rises, counts reset and archive rules are the module's own): archive; narrow (the note's text unchanged, which also
   counts as a confirmation); merge (create the new note, archive the originals). Set `approved`, record
   each merge's `createdNoteId` and `decidedAt`. Any failure rolls the whole transaction back.

After commit: the cleanup and every written note are pushed to the owner's pages, and each merged note
gets the token counts measured at proposal time. `server/modules/notes/cleanups.ts:449-539`;
`shared/validation/NoteCleanup.ts:170-184`

### Reject

`POST /api/v1/note-cleanups/:id/reject`: an `open` proposal becomes `rejected` and no note changes (409
when not open). The answer is the cleanup; its `sessionId` is the cleanup session, which the Inbox opens
as a chat (`/sessions?id=<sessionId>`) so the owner can say what to change. The server opens nothing. The
agent may then send a new proposal. `server/modules/notes/cleanups.ts:541-562`;
`client/src/features/inbox/components/CleanupDetail.tsx:248-259`;
`client/src/features/notes/components/CleanupSlot.tsx:12-13`

## REST API

Every route is under `/api/v1` and acts as the signed-in owner; a note or cleanup of another user is a
404, like a missing one. `server/transport/http/routes.ts:34-40`

### Notes

| Route                                   | Body or query                                                                                                                                                                                       | Answer                                                                                                                                                                                                                       |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /notes`                            | `agentId`, `projectId` (`<id>`: notes whose set holds that project; `none`: global notes only), `state` (`active` default, `archived`, `all`), `limit` (1 to 200, default 50), `before` (a note id) | `{notes, nextBefore}`: a page of notes, newest first (highest id), with `roleIds` and `projectIds`; send `nextBefore` as `before` for the next page, `null` on the last. An expired note not yet archived is listed as live. |
| `GET /notes/:id`                        |                                                                                                                                                                                                     | One note.                                                                                                                                                                                                                    |
| `POST /notes`                           | `agentId`, `title`, `readWhen`, `body`, `trigger`, and optional `share`, `roleIds`, `projectIds` (a list of project ids), `expiresAt` (defaults: private, none, global, no expiry)                  | `201`, the note.                                                                                                                                                                                                             |
| `PUT /notes/:id`                        | `version`, `title`, `readWhen`, `body`, `trigger`, optional `share`, `roleIds`, `projectIds` (left out keeps them, `[]` makes it global), `expiresAt` (left out keeps it, `null` clears it)         | The note. 409 on a stale `version`.                                                                                                                                                                                          |
| `POST /notes/:id/archive`               |                                                                                                                                                                                                     | The note.                                                                                                                                                                                                                    |
| `POST /notes/:id/restore`               |                                                                                                                                                                                                     | The note.                                                                                                                                                                                                                    |
| `GET /notes/budget`                     | `agentId`, `projectId`                                                                                                                                                                              | Budget use, see [Budget](#budget).                                                                                                                                                                                           |
| `GET /notes/budget/overview`            |                                                                                                                                                                                                     | One budget row per agent and project.                                                                                                                                                                                        |
| `PUT /notes/budget/projects/:projectId` | `{"tokens": 0..200000 \| null}`                                                                                                                                                                     | `{projectId, tokens}`.                                                                                                                                                                                                       |

`server/transport/http/notes.ts:31-74`; `shared/validation/Note.ts:162-226`. The owner's `agentId`,
`projectIds` and `roleIds` must be the owner's own (400 naming the field). An unknown field is refused. A write returns the note at once, counts still `null` where text changed, and is
pushed as a `rowUpdated` message to the owner's other open pages.
`server/modules/notes/notes.ts:24-42,102-120`

### Cleanups

| Route                             | Body or query                                | Answer                                   |
| --------------------------------- | -------------------------------------------- | ---------------------------------------- |
| `POST /note-cleanups/start`       | `{agentId, projectId \| null}`               | `{sessionId, cleanupId, alreadyRunning}` |
| `GET /note-cleanups`              | `status`: `open` (default), `decided`, `all` | Cleanups, newest first.                  |
| `GET /note-cleanups/:id`          |                                              | One cleanup (not a `started` one).       |
| `POST /note-cleanups/:id/approve` | `{proposedAt}`                               | The `approved` cleanup.                  |
| `POST /note-cleanups/:id/reject`  |                                              | The `rejected` cleanup.                  |

`server/transport/http/noteCleanups.ts:24-44`. A cleanup view carries `status`, `summary`, `changes`,
`notes` (each touched note as it is now; `exists: false` when gone), `versions`, `staleNoteIds`, `budget`,
`refusal`, `proposedAt`, `decidedAt`, `sessionId`. `shared/validation/NoteCleanup.ts:90-138`

### Errors

| Status | Cause                                                                                   | Body                                                               |
| ------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 400    | Malformed body, or an agent, project or role that is not the owner's                    | `{error, issues: [{path, message}]}`                               |
| 404    | No such note or cleanup, or another user's                                              | `{error}`                                                          |
| 409    | Stale note `version`; a cleanup not open; an approval with a replaced or stale proposal | `{error, current}`: the note or cleanup as it is now               |
| 500    | A database failure                                                                      | `{error: "Something went wrong"}`; the cause is logged, never sent |

`server/modules/notes/errors.ts:5-15`; `server/transport/errors.ts:41-45,154-170`
