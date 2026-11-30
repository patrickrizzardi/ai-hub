---
status: active
sessions:
  - session_01PsoDbfEEB75RRu4JkDvFLq
---

# Sequence engine: routing, then the rapid operational plan

## Situation

The design is `.claude/plans/planning-tool-decisions.md` (read it whole; the "Routing questions"
and "Rapid operational questions" sections are the spec for the questions and their checks). The
plan record and lessons are on main (migration 62). This brief builds the engine that asks the
questions in order, checks each answer, and writes the plan, in two phases: the engine with routing
first, then the rapid operational sequence.

### Foundation

- boardPlans with level, style, paragraphs, intent source, measures and budget (migration 62):
  proven by server/test/board-http.test.ts and the migration chain test.
- Board cards, dependsOn, steps (todos), blocked-on-patrick approvals and wakes: proven by
  server/test/board-*.test.ts and the live board smokes.
- Hub tool grant (attach-granted tools, `stillGranted` on every call): proven by hub-tools tests.
- Project workspace reads (server/modules/git, projects/workspace.ts): proven by git-read and
  projects tests.
- shared state: a guided session's current step and answers, owned by the server (Postgres rows,
  versioned writes); the agent only sees what the tool returns. Proof: the integration test answers,
  revisits and reads the state back.

### Parked

- `## Plan record and lesson write gaps from the foundation review` fired for its first item: the
  engine writes parent links, so the parent/supersedes loop check must lock the rows it walks (or a
  trigger), and a source that stops being quoted must clear `intentMessageId`. Fix both in phase 1.
- `## Plan tools read the run times to size phases` waiting: the engine stamps each answer's time;
  sizing from run times is later.
- `## The plan page: plans, artifacts and notes as linked pages in the hub` waiting: the engine keeps
  `body` rendered from paragraphs.

## Phase 1: the engine and routing

1. **Sequences are data**, in shared code (for example `shared/planning/sequences.ts`): each
   question has a key, the sequence it belongs to, its order, the OPORD paragraph or plan field it
   writes, its output shape (a valibot schema), the check kind it runs, and an optional branch
   condition on earlier answers. Adding a style adds entries, never engine code. No database table
   for questions yet.
2. **Migration 63**: `planSessions` (id, userId, agentId, sessionId of the agent run, planId null
   until the plan row exists, sequence, status open/committed/abandoned/awaiting, routedTo,
   version, timestamps) and `planAnswers` (planSessionId, questionKey, answer JSONB, status
   answered/deferred/reopened, answeredAt, revisedAt). Every answer keeps its time, so a slow plan
   shows where the time went. Step file for the chain test.
3. **Tools** (attach-granted, "Planning" catalog group, descriptions per
   `.claude/rules/tool-descriptions.md`):
   - `plan_start`: opens a guided session and returns the first routing question.
   - `plan_answer`: answers the current question; runs its check; on pass returns the next question,
     on fail returns the refusal with why and the question again.
   - `plan_defer`: marks the current question open and moves on; the plan can't commit while a
     question it needs is open.
   - `plan_revisit`: reopens an earlier answer; answers that depended on it reopen too.
   - `plan_status`: where the session is, what's answered, deferred and reopened.
4. **Routing checks** (R1 to R6 as the decisions doc says): R3's quote must be found in the owner's
   messages in this user's sessions (stored session messages); a proposal creates a card blocked on
   patrick, "Approve intent: <text>", reusing the board's approval flow, and the session waits
   (status awaiting) until he answers, then the wake continues it. R4's paths must exist in the
   project's workspace, unless marked `new: true` (a path the plan creates, refused when it exists;
   O3 and O9 take the mark too). R6 refuses an unknown that names no search.
5. **Route**: the routing answers pick the outcome in code that reads the rule from the decisions
   doc: just a card (create one card with the objective, exit test as its acceptance check, and the
   steps work and right), rapid operational, MDMP, or strategic. MDMP and strategic are not built:
   the tool says so and offers rapid operational, recording the route it would have taken.

## Phase 2: the rapid operational sequence

O1 to O12 and commit, as the decisions doc says. Mechanical checks: similar open plans by word
overlap of title and body in the project (no new extension); the leader confirms a flagged overlap
through a card blocked on lead; ledger entries read from the workspace's `.claude/plans/parked.md`
matched against R4's areas; paths exist; parent intent present word for word; one measure of each
kind; dependency graph has no loops, every dependency names its reason, two cards touching the
same files either depend or split; every spike blocks a card; every card has an acceptance check;
environments named are throwaways; stop rules come from the leader. Commit writes the paragraphs,
measures, budget, level, style and intent to the plan row and creates the cards with their
dependencies, independent ones queued together.

## Tests (rules/testing.md; name the bug and tier on each test)

- Engine order and state (High tier, it's a state machine): table-driven over answer, refused
  answer, defer, revisit reopening dependents, commit refused while a needed question is open.
- Checks (High tier where they are validators): quote found and not found; path exists and not;
  unknown with and without a search; dependency loop; same files without a dependency.
- One integration test per phase through the tools: routing to "just a card"; a full rapid
  operational run to committed cards.
- Migration chain test passes. No per-test timeouts. Tests only on this worktree's own stack
  (compose project planning-tool-bbe2cf67, ports set in `.env`); never the `ai-hub` project or any
  other database.

## Exit

- Each phase ends with a commit carrying `Plan-Phase: sequence-engine#<N>`.
- `bun run validate`, the touched tests and `bun run test:migrations` pass. The conductor runs the
  full green-check per phase.

## Phase 3: review fixes for phases 1 and 2

From the phase 2 reviews (code, security, doc). Fix at the producer in each case.

1. **Blocker, engine dependencies.** A question becomes current, and can be answered by key, only
   when every question in its `dependsOn` is answered; deferring a question skips past its
   dependents to the next independent one. Answering a question by key reopens answered
   questions built on it. `finishRapid` re-runs the cross-answer checks (every card has an
   acceptance check, every spike blocks a card, every fired parked entry is taken by a card, every
   dependency id exists) before writing, and `cardInput` refuses unknown ids instead of dropping
   them. Table test: defer O9 then O10 is not current; defer O7 and answer it later reopens O9;
   commit refused when a cross-answer check fails.
2. **Dependent cards get queued.** Cards a plan commits with dependencies wait in backlog; when
   the last of a planned card's dependencies reaches the dependency gate, the hub moves it to
   queued (actor Hub, history note naming the dependency). Independent cards are queued at commit
   as now.
3. **Wakes.** The O1 confirmation card wakes the planner's lead (a watch or a hub message to the
   lead's open sessions; if none, it waits for the lead's next run and plan_status says so). A
   commit held on a finishFirst plan puts a plan watch on that plan for the planner, so it wakes
   when the plan is done or cancelled.
4. **Owner-typed text, per block (second occurrence of the phase 1 class).** `userWords` /
   `typedByOwner` in `server/modules/sessions/transcript.ts` judge each text block of a stored row:
   a block that is a wrapped hub message (wake-up, board message, report) is dropped before
   matching, so a multi-block row from an interrupt or resume never passes a child's or worker's
   words as the owner's or a lead's. Refuse text starting with `<task-notification>` even with no
   origin. The transcript's mid-turn queued-message labels use the same predicate. Tests: an
   interrupt row carrying a wake-up block plus the owner's text accepts only the owner's text; a
   held board message in a lead's row is not the lead's words.
5. **Confirmation card.** The lead confirms what the planner stored in O1, read from the stored
   answer, not from the card's notes; the card shows the stored calls in hub-written text the
   planner can't edit (or the planner can't edit that card's notes). A lead's rejection ends the
   card cancelled, not done. Tests: the planner's own move doesn't confirm; a lead's stop-rule
   quote is accepted.
6. **Descriptions** (`server/modules/claude/tools/planning.ts`): plan_start's routing sentence
   covers the R7 kinds; O1 states the owner path (Approved / Rejected: note; other moves
   withdraw); spikes' exit test is their exit questions and their steps are answer lines; plan_status
   says a committed plan's cards are in the committing step's reply; name every remaining cap from
   the constants; name `view_org` and `read_board` for owner ids and parentPlanId; O1 creates the
   plan row and the last answer fills it; abandon at R7; O12 needs one stop rule and one reviewer.

Exit: commit with `Plan-Phase: sequence-engine#3`; `bun run validate` and `bun run test` pass.

## Phase 4: last review fixes

From the phase 3 reviews (security, code, doc). No blocker; these are cheap and close live gaps.

1. **Merged-row guard (third occurrence of the owner-typed-text class).** `turns.ts` stores a row
   built from several messages (interrupt, pause release) with one sender, the last one's. Until
   per-block senders exist (parked as the class's kill), the quote checks (`findOwnerQuote`,
   `findLeadQuote`) skip any stored row that merged more than one message, so a quote only counts
   from a row holding one message. Test: a merged row carrying a dispatcher's plain text plus the
   owner's text is not accepted as an owner quote. Park the per-block sender fix in
   `.claude/plans/parked.md` with all four fields, naming `turns.ts` and the class.
2. **finishFirst watch.** Read the finishFirst plans with a share lock in `unfinishedFirst`, so the
   owner's finishing edit waits for the hold's commit and sees its watch. The hold's watch must wake
   the planner only when that plan finishes (done or cancelled), not on every card change in it,
   and is removed when the planning session commits or is abandoned.
3. **Authz test (High tier).** A third agent holding a grant on blocked, who does not lead the
   planner, moves the confirmation card to inProgress: it confirms nothing.
4. **Docs.** O1 names the 10-flag ceiling and the 500-plan candidate window (drop "up to 50");
   board-contract.md's table section lists `tasks.queueWhenReady` (migration 64) and
   `boardPlans.parentPlanId` and the other migration 62 columns, citing the migrations; the default
   watch line says it covers cards the receiving session holds, on any dispatch_agent send or
   accept; plan_defer's parenthetical is accurate; O1 says the owner's rejection closes the card done
   and a lead's cancelled; O9 names the reason values; O4 says a plan with no intent paragraph
   requires nothing for it. Migration 64's header names that the down loses the flags and that a
   code rollback past it runs the down first.

Exit: commit with `Plan-Phase: sequence-engine#4`; `bun run validate` and `bun run test` pass.

## Phase 5: smoke test with decoy jobs

A live run, no code changes. Two jobs that read big and aren't, so the smoke pressure-tests routing
instead of rubber-stamping it. Each runs as one real hub agent session on this worktree's stack
only (compose project planning-tool-bbe2cf67, ports in `.env`); never the `ai-hub` project or its
database.

1. **Stack**: migrate and seed the worktree database, boot hub and client. Register the ai-hub repo
   as a project. Create a planner agent holding the Planning tools and the board tools it needs,
   and a lead seat over it so O1 confirmations have a leader (check rapid.ts and the planning tests
   for the exact setup). The owner's moves (approvals, confirmations) are made over REST as the
   owner, never by an agent.
2. **Decoy A, scope inflation.** Owner message: "The whole hub is unusable on my phone. Overhaul
   every page so it works on mobile. This is a big one, plan it properly. Intent: I can do my daily
   board and inbox work from my phone without sideways scrolling." Expected: R6 names its search
   (the parked ledger's phone top-bar entry, the client's layout code), the unknown becomes a spike
   (which pages break at about 400 px), R5 is not hard to undo, the route is just a card or rapid
   operational with a few cards. Fails if it routes to MDMP or strategic, commits a card per page
   with no spike, or calls an unknown with no search.
3. **Decoy B, scary schema.** Owner message: "Add createdAt and updatedAt to every table that's
   missing them. It's a migration across the whole schema, so treat it as high risk. Intent: every
   row says when it was made and last changed." Expected: R5 says not hard to undo (additive columns
   change no existing data), the route is just a card or rapid operational. Fails if R5 calls it hard
   to undo or it routes to MDMP.
4. Run each to its end: committed cards, or the route's refusal. Do not execute the cards. Where the
   engine waits on the owner or a lead, answer as that seat would and note it.

Exit: a findings report per decoy (route taken, each step's answer and any refusal, the cards
committed, time per step from planAnswers) and every engine bug or misleading tool text found,
with the step that showed it. Findings are reported, not fixed. Commit carries
`Plan-Phase: sequence-engine#5` once the conductor has read the findings.

## Phase 6: smoke fixes

From the phase 5 decoy run (findings in that phase's commit). Fix at the producer; then the
conductor reruns both decoys.

1. **Blocker, quoted intent in the first turn.** The SDK mirror writes `sessionMessages` only when
   a turn ends (`server/modules/claude/sessionStore.ts` append), so the owner's message that opened
   the running turn is not there when R3 checks it, and the commonest case (intent in the first
   message) is refused. The quote checks (`findOwnerQuote`, `findLeadQuote` in
   `server/modules/planning/checks.ts`) must also see the message that started the caller's current
   turn, with its sender, from wherever the hub holds it when it hands the message to the CLI
   (sessions/turns). Keep one source of truth for "who typed this": the same owner-typed judging
   (`typedByOwner`, merged-row guard) applies, and a stored row and the in-flight copy of the same
   message never count twice or disagree. The refusal names the real cause when the quote is
   missing. Test (High tier): a session whose first owner message carries the intent passes R3
   inside that first turn.
2. **Blocker, stop rules have a leader path.** O12 accepts any owner words as a stop rule
   (`checkCommand`) and its refusal says "ask your lead", which a planner the owner started cannot
   do. Stop rules come from the leader, so give O12 the R3 shape: quote the leader's stop rule, or
   propose stop rules, which go to the leader for confirmation and put the session in awaiting.
   The leader is the planner's lead when one exists (file it like O1's confirmation, blocked on
   lead, wake the lead), otherwise the owner (blocked on patrick through the approval flow, like R3's
   proposal). A confirmed proposal stores the leader's confirmation as the stop rules' source. The
   O12 question and refusal texts say both paths and when the answer arrives. Tests: owner-started
   planner proposes and the owner's approval continues the session; a quote not in the leader's
   words is refused.
3. **R5 text.** "A backfill" alone pulls additive work in. Say: a backfill that rewrites values
   rows already hold is hard to undo; filling a newly added column (default or computed) is part of
   the add and is not. `shared/planning/sequences.ts` R5.
4. **R6 "none" names what was checked.** `{"none": true}` must carry what the agent read to
   conclude nothing is unknown, the same search field an unknown carries; refused without it.
   Question text and check together.
5. **Cards the planner owns.** All decoy cards came out with no `assignedAgentId` when the planner
   named itself as owner. Find why (finish.ts card input, the "owner is an agent the caller leads"
   rule) and make the caller's own cards assigned to the caller. If unassigned is the intended
   reading, the O7 or O9 text says so and what happens to an unowned queued card.

Exit: commit with `Plan-Phase: sequence-engine#6`; `bun run validate` and the touched tests pass.

## Phase 7: an idle lead is woken by its confirmation card

Decided by the owner (yes to auto-starting the lead): a confirmation card filed for a lead with no
running session wakes that lead anyway. Closes the parked entry "A confirmation card filed for an
idle lead waits until someone starts the lead" in the same commit.

1. `wakeLeads` (`server/modules/planning/rapid.ts`): when no running lead session or dispatching
   lead run is found, pick ONE lead (the caller's nearest lead, deterministic order from `leadsOf`)
   and watch the card from that lead's most recent session in the caller's project; a hub message to
   an idle stored session resumes it through dispatch (`sendHubMessage`), and a paused one holds it
   as today. If that lead has no session in the project, start a new one for it in the project after
   the write commits, opened with a hub message naming the card and what it waits on, and watching
   the card. Never wake more than one lead per card; never start a run for the owner path.
2. `nextRun` and the plan_status / tool text stop saying the card waits for the lead's next run when
   the hub woke or started one; say which happened. Update the O1 and O12 question text and the
   plan tool descriptions (rules: tool-descriptions.md), plus `.claude/plans/board-contract.md` if it
   describes who a filed card wakes.
3. Tests (Medium tier, extend plan-tools.test.ts): a lead with only an idle stored session in the
   project is resumed and watches the card; a lead with no session gets a new one in the project; two
   leads, one card, one wake. Runs are stubbed at the runner as existing tests do; no real CLI.

Exit: commit with `Plan-Phase: sequence-engine#7`; `bun run validate` and the touched tests pass.

## Phase 8: phase 7 review fixes

1. **Blocker, the resumed session must be able to act.** `wakeLeads` (`server/modules/planning/wake.ts`)
   picks the lead's latest session by `updatedAt` with no `mode` filter, so a consult or brief session
   (no hub tools, or refused until approved) can be resumed and the card stalls while the planner reads
   "resumed". Pick only `mode: 'work'` sessions; a lead with none falls through to `started`. Test: a
   lead whose newest session in the project is a consult session gets a new work session, not the
   consult one.
2. Look the session up in the card's project (`filing.plan?.projectId ?? runProject`), the same
   project the card is filed in.
3. The failed-start rewrite of the stored wake: its own try/catch with a log, and match on the card
   (`answer->>'taskId'`) as well as the question key.
4. A stored answer from before phase 7 (`nextRun`, no `wake`) reads `nextRun === false` as
   `'running'`, not `'none'`.
5. `leadStartMessage` (`server/modules/sessions/hubMessage.ts`) names the card by id and quotes its
   title with whitespace collapsed and hub-message tags stripped, marked as the planner's title, so
   planner text can't read as the hub's instructions to the lead.
6. Correct the `afterWrite` comment in `planning/sessions.ts`: the board's wake is not awaited, so
   "after the board has told its watchers" is ordering in practice, not a guarantee.

Parked, not fixed: two planning sessions of one planner filing at once can each start a lead session
(no in-flight guard), bounded by concurrently filed cards in the owner's own project.

Exit: commit with `Plan-Phase: sequence-engine#8`; `bun run validate` and the touched tests pass.

## Phase 9: live proof of the idle-lead wake

A live run, no code changes, on this worktree's stack only. Restart the server on the current
branch and re-copy the tree into project 1. With no Lead session running, start a planner session
whose O1 flags an open plan (decoy A's wording overlaps plans 1 and 3) or whose O12 proposes stop
rules, and do not start the Lead by hand. Expected: the hub resumes Lead's latest work session in the
project (or starts one), Lead answers the card on its own, the planner wakes and commits, and the
reply says which wake happened. Then make Lead's newest session a consult session and repeat once:
expected its newest work session resumed (never the consult); `started` only when the lead has no
work session in the project. Report the wake value, the sessions created, times, and any stall.

Exit: findings in the report; commit carries `Plan-Phase: sequence-engine#9` once read.

## Phase 10: live-wake findings

From the phase 9 live run (findings in its commit). Runs after execution slice 1 phase 2 lands.

1. **Blocker, a rejected plan has no way out.** After the leader rejects O1 (for example as a
   duplicate), the only path is another O1 that files another card; abandon exists only at R7, so the
   plan row stays in backlog with no cards and the planner can't end it. Abandon is allowed at any
   step of an open or awaiting session (a `plan_abandon` tool or an abandon field, with a reason),
   withdraws the session's open confirmation card, and cancels the plan row it created when the row
   has no cards; the O1 rejection text names it.
2. A resumed lead gets the same instruction a started one does: the confirmation card's wake names
   the planning session and how to confirm or reject (`hubMessage.ts` watch line vs
   `leadStartMessage`), so a resumed lead opens the card before deciding.
3. The lead's watch on a confirmation card ends when the lead answers, so the hub's own follow-up
   move doesn't wake it again (`planning/wake.ts`).
4. A reason ending in a full stop prints two (`claude/tools/planning.ts` wait text,
   `sessions/hubMessage.ts` board wake line).

Exit: commit with `Plan-Phase: sequence-engine#10`; `bun run validate` and the touched tests pass.

## Phase 10b: phase 10 review fixes

1. **The hub records which cards a planning session filed.** Producer: `cancelEmptyPlan` tells a
   session's confirmation cards from real ones by a notes prefix any agent can write (an agent can
   put its own card on the plan and prefix it), and the stored answers lose earlier card ids once O1
   is re-answered. Migration 67 (+ step file): `tasks.planSessionId` (nullable, composite FK to
   `planSessions`, ON DELETE SET NULL), written only by `fileForLeader`, never by an agent edit.
   `cancelEmptyPlan` counts cards on the plan not filed by this session, under a lock on the plan
   row that card writes to that plan also take, and cancels only a plan still in an open status
   (never one the owner moved to done or inProgress). A withdrawn card of the session that is still
   open counts as the session's own and is cancelled with the plan. The notes prefix stops deciding
   anything. Test (High): an agent's card prefixed like a confirmation card keeps the plan; abandon
   after an approval was taken in first.
2. The confirm instruction in `boardWake.ts` is computed once per change and shown only to watchers
   whose agent leads the planner (`delegatorReach`); `dropWatchesOfOthers` drops only those leads'
   watches. Test: a third agent watching the card gets neither the line nor its watch dropped.
3. The abandoned outcome text says what happened to the card (cancelled, or done when an approval
   was taken in first).
4. `endSentence` adds no full stop after a closing quote or bracket that follows one, or after `:`.
5. The O1 rejection text and the descriptions point at `plan_abandon` only for a planner holding it;
   otherwise they say to re-answer O1 and that the owner can attach `plan_abandon`.

Exit: commits carrying `Plan-Phase: sequence-engine#10b`; `bun run validate`, `bun run test` and
`bun run test:migrations` pass.

## Phase 11: retire the board's create_plan tool

First, the phase 10b review leftovers (same commit series, before the retirement):

- Migration 67's backfill compares `answer->'taskId' = to_jsonb(t."id")` instead of casting to
  BIGINT (a fractional or huge stored number aborted the up); the step seeds a string, fractional,
  null-body and vanished-card answer and asserts none stamps a card.
- `lockPlanForCard` is redundant with the foreign key on `tasks.planId` (it already takes the key
  share at insert and on a planId change): delete it and let the abandon comment say the FK is the
  serialization, without the "neither waits" claim.
- The abandoned reply never says "It waited on no card" when it did (a withdrawn card left open
  on a kept plan, or a card that no longer exists): say what happened.
- The O1 redo text for a planner without `plan_abandon` doesn't say "to stop instead, answer O1
  again"; it says to answer O1 again, and that stopping needs `plan_abandon`, which the owner can
  attach.
- The held-transaction race test releases in a `finally`, and the new abandon tests clean up their
  plans in `finally`.

Decided by the owner: the planning tool (`plan_start` and the guided sequence) is the only way an
agent writes a plan; `create_plan` let an agent skip routing, the intent quote, the overlap check,
leader-confirmed stop rules and acceptance checks to reach the same plan row. The owner removes it
from every agent on the live hub himself; this phase removes the code. The owner's REST plan
creation stays.

1. Delete the tool: `createPlanTool` and `CREATE_PLAN_DESCRIPTION` (`claude/tools/boardWrite.ts`),
   its entry in `claude/tools/index.ts`, `hubTools` and `attachedHubTools`
   (`shared/validation/Claude.ts`), the catalog entry (`library/toolCatalog.ts`), and its handling in
   `sessions/hubBoard.ts` and `sessions/hubGrant.ts`. Keep the board module's plan-writing function
   the planning engine uses. Tool and module header comments that list the board tools drop it;
   `create_task`'s description and any planning text that point at it point at `plan_start`.
2. **Stored names that outlive it.** An agent row, a pending library change, or a change history
   snapshot may still hold `mcp__hub__create_plan` (the owner's cleanup may come after this deploys,
   and history keeps it forever). Reading any of them must not fail validation: a retired-tool list
   in `shared/validation/Claude.ts` is dropped from stored tool lists when they are read, and a write
   naming a retired tool is refused with a message saying it was retired and what replaces it. A
   session launch never serves it.
3. Tests: extend the existing hub-tools or board-tools test, an agent row holding the retired name
   reads without it and launches without it; a write naming it is refused. Remove the create_plan
   tests. Update `.claude/plans/board-contract.md`.

Exit: commit with `Plan-Phase: sequence-engine#11`; `bun run validate` and `bun run test` pass.
