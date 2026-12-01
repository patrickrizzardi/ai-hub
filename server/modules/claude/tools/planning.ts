import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  AGENTS_MAX,
  AREAS_MAX,
  DELIVERABLES_MAX,
  HARD_TO_UNDO_MAX,
  SEARCHED_MAX,
  SENTENCE_TEXT_MAX,
  SHORT_TEXT_MAX,
  TEXT_MAX,
  UNKNOWNS_MAX,
} from '../../../../shared/planning/answers';
import {
  MIN_ACTION_WORDS,
  MIN_QUOTE_WORDS,
  QUOTE_CANDIDATES,
} from '../../../../shared/planning/checks';
import {
  OVERLAP_CANDIDATES,
  OVERLAP_MAX_FLAGS,
  OVERLAP_MIN_SHARE,
  OVERLAP_MIN_SHARED,
} from '../../../../shared/planning/ledger';
import { DOC_CANDIDATES_MAX, DOCS_MAX } from '../../../../shared/planning/docs';
import { RAN_BEFORE_SESSIONS_MAX } from '../../../../shared/planning/ranBefore';
import {
  dependencyReasons,
  RAPID_CAPS,
  SPIKE_TIME_BOX_MAX,
} from '../../../../shared/planning/rapid';
import { LARGE_AGENTS, LARGE_AREAS } from '../../../../shared/planning/route';
import {
  BANK_GROUPS,
  CHALLENGE_MIN_WORDS,
  CITED_MAX,
  PROBES,
} from '../../../../shared/planning/brainstorm';
import { questions, questionsIn } from '../../../../shared/planning/sequences';
import { OWNER_MARKDOWN, OWNER_MARKDOWN_FIELD } from '../../../../shared/ownerText';
import { INTENT_READING_CAPS } from '../../../../shared/validation/Board';
import type { SequenceName } from '../../../../shared/planning/sequences';
import type {
  PlanChatWhy,
  PlanDrawnOn,
  PlanOutcome,
  PlanSessionView,
  PlanShown,
  PlanStep,
  PlanWait,
} from '../../../../shared/validation/PlanSession';
import { escapePromptText } from '../../notes/promptText';
import { REVISE_CAPS } from '../../planning/revise';
import { TITLE_MAX } from '../../planning/steps';
import { endSentence, failure, signalOf, toolText } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * plan_start, plan_answer, plan_defer, plan_revisit, plan_abandon and plan_status: an agent's guided planning
 * (and plan_revise_parent, which reopens a strategic parent's answer from a round's decision card)
 * session (planning/sessions.ts), which asks the planning questions one at a time
 * (shared/planning/sequences.ts), checks each answer, routes the work, and writes the plan. Granted
 * by attaching each to the agent (shared/validation/Claude.ts attachedHubTools). Every answer names
 * the session's state and the question to answer next, so the agent never has to remember where it
 * was. The question lists and the caps in the descriptions come from the code that asks and checks
 * them.
 */

const keysOf = (sequence: SequenceName): string =>
  questionsIn(sequence)
    .map((question) => `${question.key} ${question.title.toLowerCase()}`)
    .join(', ');

const CAPS = `Text fields hold up to ${TEXT_MAX} characters, names and titles up to ${SHORT_TEXT_MAX}, except R2's youCanNow and the seam names (O6, O7) which hold up to ${SENTENCE_TEXT_MAX}`;

const C = RAPID_CAPS;

// Which questions are built on which, from sequences.ts dependsOn.
const BUILT_ON = questions
  .filter((question) => question.dependsOn.length > 0)
  .map((question) => `${question.key} on ${question.dependsOn.join(', ')}`)
  .join('; ');

// What a planner does when R5's items are turned down: answer it again, and end the session when it
// holds plan_abandon; a planner without the tool is told the owner can attach it.
const riskRedo = (holdsAbandon: boolean): string =>
  holdsAbandon
    ? 'answer it again with what the owner said changed, or end the session with plan_abandon when the plan should not go ahead'
    : 'answer R5 again; stopping instead needs plan_abandon, which is not attached to you and which the owner can attach';

const waitRedo = (on: PlanWait, holdsAbandon: boolean): string =>
  (
    ({
      intent: 'R3 is reopened: quote the owner, or propose again.',
      risk: `R5 is reopened: ${riskRedo(holdsAbandon)}.`,
      mission: 'S1 is reopened: quote the owner, or propose again.',
      cap: "S2 is reopened: quote the owner's spend cap, or propose one again.",
      round: `E4 is reopened: ${holdsAbandon ? 'answer it again within the round cap, or end the session with plan_abandon' : 'answer it again within the round cap'}.`,
    }) as Partial<Record<PlanWait, string>>
  )[on] ?? '';

const PROBE_LIST = PROBES.map((probe) => `${probe.key} ${probe.title.toLowerCase()}`).join(', ');

const BANK_LIST = BANK_GROUPS.map(
  (group) => `${group.name} Q${group.letter}1 to Q${group.letter}${group.questions.length}`,
).join(', ');

// Where a question to the owner goes and when its answer arrives (planning/owner.ts, sessions/planChat.ts).
const ASKING_TEXT = `Every question to the owner goes to them in your own session's chat first, when you call plan_answer, and to its card only when the chat cannot settle it. In chat it is a choice between approving (the option named for that question) and leaving it on the card, with Other for their own words, and the call waits for their answer up to the hub's tool wait. When they answer there, the call returns with the answer already taken in, as plan_status would have given it, and you are not woken: carry on from the reply. Their words typed in chat are their own words, kept exactly as a rejection's note on the card would be (a quote the later questions ask for can copy them). The chat is tried only when it could reach them: a hub page of theirs is open, and your session is one they talk to directly (not one another agent started or holds, nor a verifier's). Otherwise, or when they pick to answer on the card, or no answer comes within the wait, or your run ends, the question stays on its card, blocked on the owner, and the session waits as it does for any card: you are woken when they answer the card, then call plan_status. The reply says which happened. An answer given on the card while the chat waits answers the chat too, and the call returns with it. The card is filed first in every case, so the owner can always answer it from the board or the Inbox.`;

const planStartDescription = (holdsAbandon: boolean): string =>
  `Open a guided planning session for a piece of work and get its first question. The session first asks the brainstorm (${PROBE_LIST}): six questions for the owner, one at a time, each answered in the owner's own words and followed by your own challenge to the answer; plan_answer says how. Then it asks the routing questions one at a time (${keysOf('routing')}; R7 only when the route is one the hub has no questions for), checks each answer, and routes the work. Along the way the owner is asked at four checkpoints, and the session waits for each answer: the intent read-back after O4, the unknowns and spikes at O7, the approach pick at O8, and the whole draft at O14 (S8 for a strategic plan, E8 for an experiment round) before anything commits. Each ask goes to the owner in your chat first, and to a card when they are not there or do not answer (plan_answer says how). One area, one agent, no unknowns and nothing hard to undo becomes one card on the task board with no plan. Anything bigger goes on to the rapid operational questions (${keysOf('rapid')}): O1 creates the plan row, the answers after it fill it, and once the owner approves the whole draft at O14 the plan commits, writing every paragraph and putting its cards on the board. That approval is the owner's only one: the committed plan is approved, no "Approve plan" card is filed, nothing in it is held, and its queued cards can be accepted from the moment it commits (a note on the draft instead reopens a question; it never cancels the plan). Every plan belongs to a project: a rapid or strategic plan to your session's project, an experiment line's plan to its strategic plan's. So while your session is in no project, the routing answer that would go on to the rapid or strategic questions is refused with nothing saved (move the session with change_project, which applies from your next message, then answer again), and so is the answer that creates the plan (O1, or the last strategic answer) if the session has moved to no project since; the single-card route needs no project. A goal (R1 kind goal: a number to reach by a date) goes on to the strategic questions (${keysOf('strategic')}), which commit a parent plan with its lines of effort and no cards once the owner approves the whole draft at S8: the intent, constraints and measures come from the owner, so S1 quotes the owner or waits on their approval, and so does S2's spend cap: the owner decides it, quoted from their words or proposed on a card they approve while the session waits (you never set it yourself). The cap is the strategic plan's own, for the product it grows: no cap is stored anywhere else, and amount 0 means no paid spend. Each experiment round's cost, with what the plan and its other rounds have committed, must fit under it. Each line's child plan is planned later, just in time: call plan_start with parentPlanId (the strategic plan's id) and lineKey (the line's key from its S7), which is refused while the strategic plan still awaits the owner's approval on a card (only a plan committed before the draft review became their approval can; read_board shows a plan's approval), and unless the line is yours or an agent's you lead, every line it comes after has a child plan that is done, and the line has no other child open (a planning session open or waiting, or a child plan neither done nor cancelled). An experiment line opens on the experiment questions (${keysOf('experiment')}), with no brainstorm (the owner answered it for the parent), which commit the child plan and its round's cards once the owner approves the whole round at E8 (their approval of that round: the parent's approval approved no round, and no card asks again); a rapid line opens on the brainstorm and the routing questions and always goes on to the rapid ones (unless R7 is asked and answered abandon), its O4 naming that parent. The routes the hub has no questions for: an unclear problem or several deliverables (strategic planning), large work (${LARGE_AREAS} areas or ${LARGE_AGENTS} agents or more) that is hard to undo (MDMP), and otherwise a question (research), a simulation (simulation) or a campaign (marketing). For those the session records the route and asks R7: plan it with rapid operational instead, or abandon, which ends the session abandoned with the route recorded and nothing made. Answers at once with the session's planSessionId and the first question. The session is stored and belongs to your agent: only runs of your agent can continue it, in this run or a later one. plan_answer answers, plan_defer skips a question for now, plan_revisit goes back, ${holdsAbandon ? 'plan_abandon ends a session you will not finish' : 'a session you will not finish stays open, since you do not hold plan_abandon (the owner can attach it)'}, plan_status reads where a session is. A session cannot be deleted.`;

const BRAINSTORM_TEXT = `The brainstorm (${PROBE_LIST}) is asked first, one probe at a time, and every answer is the owner's words, never yours: {"quote": "...", "challenge": "..."} quotes them, found the way R3 finds a quote (a message the owner typed, or words the owner typed on an earlier brainstorm card), with your challenge: your own pushback on their answer, at least ${CHALLENGE_MIN_WORDS} words, not their words said back, stored and shown as yours, never as theirs; a quote with no challenge is refused, so the session never moves on without it. When the owner has not said it yet, send the probe to them (in chat, or on a card when the chat cannot settle it: plan_answer says how), and the session waits until they answer: {"proposal": "..."} is your draft of their answer, about three sentences at most and ${OWNER_MARKDOWN_FIELD} (they approve it, or answer in their own words: in chat, or as the note when they reject its card); {"ask": true} sends the question with no draft (their note is their answer; their approval asks for your opinion, and the probe reopens for {"opinion": "..."}). {"opinion": "..."} is your own view, sent only when the owner asked for it, in chat or on a card: they accept it, and it is stored as your opinion, never as their words, or answer in their own words instead. Once the owner has answered on a card the probe reopens for {"challenge": "..."} alone. The owner's question bank is optional (${BANK_LIST}; the hub shows each with its key in plan_status): answer any of them by key, any number, at any point of the session, the same ways, a challenge welcome and not required; answering one again replaces it. What the probes made checkable later: while B1 or B2 stands in words the owner typed, R3 and S1 refuse a proposal (quote them, from their messages or those brainstorm answers); O5 and S5 need at least one measure of effectiveness whose owner field copies the owner's B3 words; O11 needs ownerOutOfScope copying their B4 words and ownerConstraints copying their B5 words, and S2 needs ownerConstraints copying B5 (up to ${CITED_MAX} passages each, at least ${MIN_QUOTE_WORDS} words, found word for word in that answer, only whitespace may differ; while a probe holds your accepted opinion or no answer, its field takes nothing); and an O9 card touching a path the owner's B4 answer names is refused. Every later question shows the brainstorm answers it draws on.`;

const CHECKPOINTS_TEXT = `The owner checkpoints, each put to the owner like any ask while the session waits. They approve, or answer in their own words (typed in chat, or as the note when they reject the card). O4, the intent read-back: your reading and its unsure questions go to the owner; approved, the reading stands confirmed and O5 is asked; a note reopens O4 with their words kept on the answer, for you to rewrite the reading against, and the read-back goes to them again. O7, the unknowns and spikes: always asked (an empty list when nothing is unknown and every seam proven), the card shows R6's unknowns, O6's unproven seams, your spikes and what you cut; approved, they stand; a note reopens O7 with their words, and a spike they asked for covers {"owner": "their words, copied from the note"}. O8, the approach pick: at least two approaches, each with tradeoffs, and your recommendation; approved, the recommendation is the pick; a note naming one approach as listed makes it the pick; any other note reopens O8 with their words. O14 (S8, E8), the whole draft: {"ready": true} sends every paragraph as the commit would write it (a rapid draft must pass the commit's checks first) and nothing commits and no card is made until the owner approves; a note starting with a question's key (such as O8:) reopens that question and everything built on it, the review included, and any other note reopens the review with their words, for you to revisit the question it is about or send the draft again. A card moved on without an answer reopens the question that waited.`;

const planAnswerDescription = (): string =>
  `Answer a question of one of your planning sessions: the current one, or one you deferred, named by its key. ${BRAINSTORM_TEXT} ${CHECKPOINTS_TEXT} ${ASKING_TEXT} A question built on others (${BUILT_ON}) is not asked, and is refused by key, until those stand. Answering a question reopens any answer built on it. The answer is a JSON object in the shape the question shows; ${CAPS}. The words the owner reads in it (the read-back's reading and questions, a proposal, the spikes, the approaches and why) are text for the owner: ${OWNER_MARKDOWN} A spike's or card's key is a letter followed by up to 31 letters, digits, _ or -. The hub checks it before saving anything. Routing: R2 has up to ${DELIVERABLES_MAX} deliverables, and each exit test's does names an action in at least ${MIN_ACTION_WORDS} words. R3: a quote must be at least ${MIN_QUOTE_WORDS} of the owner's own words, found exactly (only whitespace may differ, starting and ending on word boundaries) in one message block the owner typed in one of their own sessions, in a message that opened a turn: the message that started the turn you are in counts (the hub holds it until it is stored), and so does any message that started an earlier turn, but one sent into a turn that was already running does not; text from another agent's session, a subagent, a background task's notification, a compaction summary or a block the hub wrapped never counts, even inside a message that also holds the owner's words; nothing counts from a stored message that carries several messages (the first message of a turn an interrupt started while earlier messages were still undelivered, or a resume started with messages held while the session was paused), since it records one sender for all of them; and only the newest ${QUOTE_CANDIDATES} owner messages holding the quote's longest word are searched; words the owner typed on a brainstorm card count too. A proposal instead files a card "Approve intent: ..." blocked on the owner, the proposal written by the hub as its blocked reason, and the session waits until they answer (you are woken with the answer; then call plan_status): Approved makes it the intent; Rejected with a note reopens R3 with the note; any other move withdraws it and reopens R3. R4: up to ${AREAS_MAX} areas and 1 to ${AGENTS_MAX} agents; every path must exist in the workspace of your session's project, relative to the repository root, unless it is one the work will create: give it as {"path": "...", "new": true}, which is refused when the path exists already (new goes with a path, and not with a system), and which works in a repository with no commits; a path with a . or .. segment, a backslash or a leading / is refused, and so is one that is a symlink resolving outside the workspace; a session whose project workspace is not ready may name systems only, or move with change_project. R5 (up to ${HARD_TO_UNDO_MAX} items) and R6 (up to ${UNKNOWNS_MAX} unknowns, each with up to ${SEARCHED_MAX} searches): a list, or none: true; an empty list is refused. R5 counts as hard to undo anything that changes or deletes existing data (a migration that rewrites, drops or retypes stored rows or columns, a backfill that rewrites values rows already hold, deletes), money and a published external API; a schema change that only adds, filling a newly added column with its default or a computed value (part of the add), and a validation schema change are not. A list of R5 items files a card "Approve hard-to-undo items" blocked on the owner, naming each item, written by the hub as its blocked reason, and the session waits until they answer (you are woken with the answer; then call plan_status): Approved lets the plan go on, once; Rejected with a note reopens R5 with the note; any other move withdraws the items and reopens R5. The cards that carry the items out need no approval of their own. Each R6 unknown is a question ending in ? that lists where you searched and what for; none: true needs searched too (up to ${SEARCHED_MAX} entries, where docs, code, plans, spikes or parked and what for), the evidence that nothing is unknown, and is refused without it. R7: rapid or abandon. Rapid operational: O1 calls every plan the hub flagged (of the newest ${OVERLAP_CANDIDATES} open plans of your project, the ones sharing at least ${OVERLAP_MIN_SHARED} and ${Math.round(OVERLAP_MIN_SHARE * 100)}% of this plan's words, at most ${OVERLAP_MAX_FLAGS}, the closest first), at most one superseded; the plan row is created with the first O1 answer, in your session's project (refused, saving nothing, while the session is in no project). Your calls stand as yours: nobody confirms them, and the plan's situation paragraph records them. O2 marks every listed parked board card, named as listed with its card number (up to ${C.parkedMarks}). O3 (up to ${C.situationItems} items; at least one, and a path marked new: true counts) and O9 paths follow R4's rule: an existing path as is, a path the work will create marked new: true (an O9 card's new path has no line range). O4 also takes reading, your own reading of the owner's intent in about 3 plain sentences (up to ${INTENT_READING_CAPS.reading} characters; not the owner's words and not the intent said back in other words, and it says what you would build differently depending on the answer), and unsure, 0 to ${INTENT_READING_CAPS.unsure} questions the owner could answer to correct the reading, each one sentence that names the choice, gives your recommended default when you have one, and ends in ?, up to ${INTENT_READING_CAPS.unsureItem} characters (an empty list: nothing is unclear; reading and unsure: ${OWNER_MARKDOWN_FIELD}); the hub stores both on the plan record, stamped with the commit's time, apart from the intent paragraph, and a plan that serves a parent stores its own, not the parent's; a single-card route has no plan and stores none. O4's parent plan (parentPlanId: read_board lists the plans and their ids) must be one of the owner's plans, and its intent and its parent's must appear word for word in carriedIntent (up to ${C.carriedIntents}); a plan with no intent paragraph requires nothing for it. O5 needs a measure of effectiveness and one of performance (up to ${C.measures}). O6 needs at least one seam (up to ${C.seams}), each proven, unproven or notApplicable, and the sharedState line. O7: up to ${C.spikes} spikes, one for every R6 unknown and unproven seam that cut does not name with why, each with 1 to ${C.exitQuestions} exit questions ending in ? and a time box of 1 to ${SPIKE_TIME_BOX_MAX} minutes. O8 needs at least two approaches, each with tradeoffs (up to ${C.approaches}), and the one you recommend among them; the owner picks. O9: up to ${C.cards} cards; every owner (O7's too) is an agent id, yours or one of an agent you lead (view_org shows your org and the agents' ids); each card touches 1 to ${C.cardTouches} areas (more is refused: split it), and has up to ${C.cardLinks} spike waits, dependencies and parked entries; every dependency names a card and its reason (${dependencyReasons.join(', ')}); dependencies have no loops; two cards touching the same path depend on each other or are split; every spike blocks a card; every fired parked entry is taken on by a card; a card's hardToUndo names an R5 item by its number from 1 (one R5 does not have is refused); the owner approved R5's items once, so the card needs no approval of its own; a card for work that already finished before the plan commits (a worker ran while the owner's checkpoints were pending) is filed with ranBefore: {sessionIds, evidence}, the 1 to ${RAN_BEFORE_SESSIONS_MAX} sessions that did the work (they ran as the card's owner, are in your dispatch tree, and have no run still open: a session still running is filed as a normal card) and a commit on the project's default branch that proves it, and the hub writes the card's history from those sessions' run records (inProgress from the earliest run start, finished at the latest run end), never from times you type; a ranBefore card has no waitsOn and depends only on other ranBefore cards. O10 needs 1 to ${C.acceptanceChecks} done criteria for every card, each plain text (a command to run, a test, a measure, what someone looks at); the hub runs none of them and writes them as the card's exit test, which the card's leader and whoever fixes it check; a ranBefore card's entry also carries claims, one {criterion, evidence} for each criterion (where its proof lives), the same claims move_task takes to finish a card with an exit test, and no other card takes claims. O11 needs up to ${C.supportItems} tools, environments and out-of-scope items, and each environment says how it is made fresh and thrown away. O12 lists every O9 card once with the verifier lenses it needs (up to ${C.cardLenses} a card, an empty list for none), each one of the lenses shown with the question: those of the verifier agents the plan or the org allows; when none are shown every card takes an empty list. A card with lenses is checked by those verifiers when its worker finishes it, before it can reach done; one with none is verified by its leader. O13 names the docs this plan makes false or leaves missing, for one docs card that edits only that: owner (an agent id, as in O9) and 1 to ${DOCS_MAX} docs, each a path from the repository root ending in .md with change update (a doc that exists in your project's workspace and describes files or behavior this plan changes) or new (one that does not exist yet, only for a contract a user or an agent relies on: an API, a hub tool, a schema, a screen's behavior) and a one-line why; or none: true with a one-line reason (the plan changes nothing anyone documents, or it is a research plan), which makes no card. The hub shows with it the docs on the project's default branch (under docs/, a README*.md, or in .claude/rules/) that mention a path or the folder of a file the O9 cards touch, up to ${DOC_CANDIDATES_MAX}, and whether an allowed verifier carries the docs lens; when the repository cannot be read it shows none and says so, and you name docs from your own recon. A refused answer saves nothing and comes back with why and the question again. A passing answer is saved with its time, and the answer is the next question. The last routing answer routes the work: for a single card, the hub creates it in the backlog as your card, unassigned, in your session's project, its title clipped to ${TITLE_MAX} characters, with the exit test as its acceptance check and the steps work and right, and the session is committed. The owner's approval of the whole draft (O14) commits the plan. First the checks across answers run again (every unknown and unproven seam spiked, every spike blocking a card, every fired entry taken on, every dependency naming a card or spike that exists, every card given done criteria, O13 naming docs with an owner or none with a reason); an answer that no longer fits the others is reopened with why, and nothing is committed until it is answered again. Then each spike and card becomes a card in the plan and your project, assigned to its owner when that is an agent you lead and left unassigned when it is you: only a lead assigns a card, and only to an agent it leads, so an agent cannot assign work to itself, and a queued card is started only by its assignee with accept_task. A ranBefore card is created already finished (done, or needsReview with its verifiers started when O12 gives it lenses), so it waits for nobody, and the cards that depend on it are queued once it reaches the dependency gate. A card you own therefore waits, queued or in the backlog, until the owner or your lead assigns it to an agent; the reply lists those cards. A spike's card has its exit questions as its exit test and one answer line per exit question as its steps; a card has its done criteria as its exit test, the paths and systems it touches as its links, its O12 lenses, and the steps work and right; each depends on the spikes it waits on and the cards it depends on. Unless O13 answered none, one more card, the docs card, is made last: owned and assigned as O9's cards are, depending on every O9 card (reason output), with the docs and the paths the cards touch as its links (up to 100, docs first), and the hub's done criteria as its exit test, for each doc: every changed or added claim cites the code it describes as path:start-end at the plan's final commit, and no sentence describes behavior the code no longer has (a new doc also: it exists and describes the contract it was added for), and last: no doc this plan did not need to change was changed; it gets the docs lens when an allowed verifier carries it, and otherwise its leader verifies it. A none answer makes no card, and its reason is written in the plan's execution paragraph. Cards with no dependency are queued together; the rest wait in the backlog, and the hub queues each once the last card it waits on reaches the dependency gate. Then the plan row gets every paragraph, the measures and status queued, written approved: the owner's approval of the whole draft at O14 (S8, E8) is their one approval of the plan, so the commit files no further approval card and holds nothing, and its queued cards can be accepted at once by their assignees. The reply lists the cards made. While a plan O1 called finishFirst is neither done nor cancelled, the commit is held: when the owner moves that plan to done or cancelled, the hub wakes the run that started the session with a message naming the session (no watch is placed, so the plan's card changes do not wake it); then plan_status commits. A question already answered is changed with plan_revisit first. Refused once the session is committed or abandoned, and while it waits on a card, until the answer comes: the next plan call takes it in.`;

const PLAN_DEFER_DESCRIPTION = `Skip the current question of one of your planning sessions for now: it stays needed, and the session moves on to the next question that is not built on it; the questions built on a deferred one, directly or through others (${BUILT_ON}), wait until it is answered. Answer it later with plan_answer and its key; a sequence does not finish (no card is made, no plan committed) while a question it needs is deferred. Only the current question can be deferred; a question from the owner's bank is optional and is never deferred (leave it unanswered). Answers at once with the next question, or with no current question when every open question is deferred or waits on one that is. Refused once the session is committed or abandoned, and while it waits on a card, until the answer comes: the next plan call takes it in.`;

const PLAN_REVISIT_DESCRIPTION = `Reopen an answered or deferred question of one of your planning sessions, and every answer built on it, directly or through other answers (${BUILT_ON}). Reopened questions keep their old answer to read, and are asked again in order, earliest first, each once what it is built on stands; answer each with plan_answer. Only questions of the sequence the session is on can be revisited: once the brainstorm has moved the session on to routing, its answers are settled, and once routing has moved it on to the rapid questions a routing answer is settled; changing one takes a new session with plan_start. A question from the owner's bank is not revisited: answer it again with plan_answer. A revisited question that goes to the owner (a probe sent on a card, O4, O7, O8, the review) goes to them again when you answer it. Answers at once with the session and its current question. Refused once the session is committed or abandoned, and while it waits on a card, until the answer comes: the next plan call takes it in.`;

const PLAN_ABANDON_DESCRIPTION = `End one of your planning sessions without committing it, at any question, including while it waits on a card: the owner's rejection of R5's items, say, when the plan should not go ahead, leaves no way on but another R5, and this is the way out. reason (required, up to ${TEXT_MAX} characters) says why; it is written on the card it closes. If the owner has already answered the card the session waits on, that answer is taken in first (an approval closes the card done), and the session then ends. If the card is still unanswered, the hub cancels it with your reason. The plan row the session created (from O1 on) is cancelled when it has not been started (still in backlog or queued: a plan the owner moved on is theirs) and the only cards on it are the approval cards this session filed, which the hub records itself, so a card you put on the plan counts as another card whatever its notes say; a plan that was started or has any other card on it is kept, and the reply says so. An approval card of this session still open (moved by someone who could not decide it) is cancelled with the plan. The reply names the card the session waited on and how it stands: cancelled, done, still open where someone moved it without a decision (on a plan that was kept), or gone. Nothing else is deleted: the answers stay readable with plan_status, and a committed session cannot be abandoned (its plan and cards are the board's, changed with the board tools). Answers at once. Refused for a session that is committed or abandoned already. An abandoned session cannot be reopened: plan_start opens a new one. Abandoning at R7 with plan_answer is the other way a session ends abandoned; it records the route, and this records none.`;

const PLAN_STATUS_DESCRIPTION =
  "Read one of your planning sessions: its sequence and status, every answer with its time, status and why it was reopened, what is still needed, the route the answers point to, the current question with what the hub shows with it, the card routing made or the plan row the session writes, and the card it waits on, if any. A committed plan's cards are not listed here: the reply of the call that committed the plan lists them, and read_board shows them after. With planSessionId it also writes what is due: if the session waited on a card the owner answers and the answer has come, it is taken in first, and the card is closed done (an answer the owner gave in chat to the plan_answer call that asked is taken in by that call already; plan_status itself never asks in chat, and a question that stayed on its card because the chat could not settle it is not asked again) (moved on without a decision: the question that waited reopens and the card is left where it was put). A proposed intent, mission or spend cap, hard-to-undo items or a round past its line's round cap: approved, the answer stands; rejected, it and those built on it reopen with the note. A brainstorm probe or bank question: the owner's approval or words become the answer (a probe then reopens for your challenge alone), or their approval of an ask asks for your opinion. The intent read-back and the unknowns and spikes: approved, they stand; a note reopens them with the owner's words. The approach pick: approved, your recommendation is the pick; a note naming one approach picks it; any other note reopens O8. The whole draft: approved, it commits; a note starting with a question's key reopens that question, and any other note reopens the review. Then a sequence whose questions are all answered is finished, which can move the brainstorm on to routing, end routing at a card it creates, move the session to the rapid questions, abandon it at R7, or commit a rapid plan with its cards (the checks across answers run again first, and a commit held on a finishFirst plan is retried). A commit writes the plan approved and files no approval card, since the owner approved the whole draft before it ran; read_board shows a plan's approval. Leave planSessionId out to list your open and waiting sessions, newest first, up to 20, which changes nothing.";

const id = z.number().int().positive();
const SESSION = 'The planning session, by the planSessionId plan_start or plan_status gave';
const KEY = 'The question, by the key it is shown with, such as R1';

const keyed = {
  planSessionId: id.describe(SESSION),
  questionKey: z.string().describe(KEY),
};

const answerInput = {
  ...keyed,
  answer: z
    .record(z.string(), z.unknown())
    .describe(
      `The answer, a JSON object in the shape the question shows. The text in it that the owner reads: ${OWNER_MARKDOWN_FIELD}`,
    ),
};

const statusInput = {
  planSessionId: id
    .optional()
    .describe(`${SESSION}. Leave it out to list your open and waiting sessions`),
};

const SEQUENCE_NAMES: Record<PlanSessionView['sequence'], string> = {
  brainstorm: 'brainstorm',
  routing: 'routing',
  rapid: 'rapid operational',
  strategic: 'strategic',
  experiment: 'experiment',
};

const WAIT_TEXT: Record<PlanWait, string> = {
  intent: 'proposed intent',
  risk: 'hard-to-undo items',
  mission: 'proposed mission',
  cap: 'proposed spend cap',
  round: 'round past its cap',
  probe: 'brainstorm question',
  bank: 'question from the bank',
  readBack: 'intent read-back',
  spikes: 'unknowns and spikes',
  approach: 'approach pick',
  draft: 'whole draft',
};

// The waits that are an approval of one answer, as before the brainstorm and the checkpoints.
const APPROVALS: ReadonlyArray<PlanWait> = ['intent', 'risk', 'mission', 'cap', 'round'];

// Why the owner's chat did not settle a question that went there first, for the line saying the card
// holds it (null: the call did not try the chat).
const CHAT_WHY: Record<PlanChatWhy, string> = {
  away: 'No hub page of the owner was open, so it was not asked in chat. ',
  refused: 'It could not be asked in chat (the owner does not talk to this session directly). ',
  card: 'You asked the owner in chat first, and they chose to answer on the card. ',
  expired:
    'You asked the owner in chat first, and no answer came within the wait, so the question is closed there. ',
  ended: 'Your run ended while the owner was asked in chat, so the question is closed there. ',
  failed:
    'The owner answered in chat but the hub could not record it on the card, so it is not taken in. ',
};

const awaitingText = (
  outcome: Extract<PlanOutcome, { kind: 'awaiting' }>,
  session: PlanSessionView,
): string =>
  `Your ${WAIT_TEXT[outcome.on]} ${outcome.on === 'risk' ? 'are' : 'is'} on card #${outcome.taskId}, blocked on the owner (${outcome.key}). ${outcome.chat === null ? '' : CHAT_WHY[outcome.chat]}The session waits: you are woken when the card is answered; then call plan_status with planSessionId ${session.id}.`;

const quotedNote = (note: string | null): string => (note === null ? '' : `: "${note}"`);

// What the owner's answer did, for the brainstorm and the checkpoints (checkpoints.ts takeIn).
const chatLead = (outcome: Extract<PlanOutcome, { kind: 'decided' }>): string =>
  outcome.via === 'chat' ? 'The owner answered in chat. ' : '';

const answeredText = (outcome: Extract<PlanOutcome, { kind: 'decided' }>): string =>
  `${chatLead(outcome)}${answeredResult(outcome)}`;

const answeredResult = (outcome: Extract<PlanOutcome, { kind: 'decided' }>): string => {
  const what = `the ${WAIT_TEXT[outcome.on]} (${outcome.waited})`;
  const how = outcome.approved
    ? 'approved'
    : `answered in their own words${quotedNote(outcome.note)}`;
  switch (outcome.result) {
    case 'stands':
      return outcome.on === 'approach' && outcome.approved
        ? `The owner approved ${what}: your recommendation is the pick, and ${outcome.key} stands.`
        : `The owner ${how} ${what}; ${outcome.key} stands.`;
    case 'challenge':
      return `The owner ${how} ${what}. ${outcome.key} is reopened for your challenge alone: answer it with {"challenge": "your own pushback on their answer"}.`;
    case 'opinion':
      return `The owner asked for your opinion on ${outcome.key}: answer it with {"opinion": "..."}, which goes to them to accept or override.`;
    case 'reopened':
      // a card the owner answered is closed done; one moved on without an answer is left open
      return outcome.closedAs === null
        ? `The owner moved the card for ${what} on without answering${quotedNote(outcome.note)}. ${outcome.key} is reopened: answer it again.`
        : `The owner sent back ${what} in their own words${quotedNote(outcome.note)}. ${outcome.key} is reopened, with what is built on it: answer it again against their words.`;
    default:
      return '';
  }
};

const decidedText = (
  outcome: Extract<PlanOutcome, { kind: 'decided' }>,
  holdsAbandon: boolean,
): string => {
  if (!APPROVALS.includes(outcome.on)) return answeredText(outcome);
  const inChat = chatLead(outcome);
  return outcome.approved
    ? `${inChat}The owner approved the ${WAIT_TEXT[outcome.on]}; ${outcome.key} stands.`
    : `${inChat}The owner did not approve the ${WAIT_TEXT[outcome.on]}${outcome.note === null ? '.' : `: ${endSentence(outcome.note)}`} ${waitRedo(outcome.on, holdsAbandon)}`;
};

const DRAWN_FROM: Record<PlanDrawnOn['form'], string> = {
  quote: "the owner's words, quoted from their message",
  ownerNote: "the owner's words, typed on its card",
  approved: 'your draft, approved by the owner',
  opinion: "your opinion, accepted by the owner; not the owner's words",
};

const drawnText = (drawsOn: ReadonlyArray<PlanDrawnOn>): Array<string> =>
  drawsOn.length === 0
    ? []
    : [
        'The brainstorm answers this question draws on:',
        ...drawsOn.flatMap((answer) => [
          `- ${answer.key} ${answer.title} (${DRAWN_FROM[answer.form]}): ${answer.words}`,
          ...(answer.challenge === null ? [] : [`  Your challenge: ${answer.challenge}`]),
        ]),
      ];

const abandonedPlanText = (planCancelled: number | null): string =>
  planCancelled === null
    ? 'No plan row was cancelled: it has no plan yet, it was started or finished, or a card of someone else is on it.'
    : `Plan #${planCancelled} is cancelled.`;

const abandonedCardText = (card: Extract<PlanOutcome, { kind: 'abandoned' }>['card']): string => {
  if (card === null) return 'It waited on no card, and no answer had been taken in.';
  const stands = {
    cancelled: 'is cancelled',
    done: 'was answered first and is done',
    open: 'was moved without a decision and is still open where it was put, on a plan that was kept',
    gone: 'no longer exists',
  }[card.status];
  return `Card #${card.taskId}, which it waited on, ${stands}.`;
};

const outcomeText = (
  outcome: PlanOutcome,
  session: PlanSessionView,
  holdsAbandon: boolean,
): string => {
  switch (outcome.kind) {
    case 'awaiting':
      return awaitingText(outcome, session);
    case 'decided':
      return decidedText(outcome, holdsAbandon);
    case 'card':
      return `Routing ended at one card: card #${outcome.taskId} is in the backlog as your card, with the exit test as its acceptance check and the steps work and right. Assign and queue it as create_task describes. This session is committed.`;
    case 'sequence':
      return `The work goes on to ${SEQUENCE_NAMES[outcome.sequence]} planning. Route recorded: ${session.routedTo ?? 'none'}.`;
    case 'abandoned':
      return outcome.reason === null
        ? `The session is abandoned at the route choice. Route recorded: ${session.routedTo ?? 'none'}.`
        : `The session is abandoned: ${endSentence(outcome.reason)} ${abandonedPlanText(outcome.planCancelled)} ${abandonedCardText(outcome.card)} plan_start opens a new session.`;
    case 'planCreated':
      return `Plan #${outcome.planId} is created; the rest of the answers fill it.`;
    case 'held':
      return `Every question is answered, and the commit waits on ${outcome.planIds.map((planId) => `plan #${planId}`).join(', ')}, which O1 called finishFirst. The run that started this session is woken when the owner moves ${outcome.planIds.length === 1 ? 'it' : 'each'} to done or cancelled; then call plan_status to commit.`;
    case 'commitRefused':
      return `The commit was refused: ${outcome.why}. ${outcome.key} is reopened, with what is built on it; answer it again and the commit is tried again.`;
    case 'committed':
      return `${outcome.taskIds.length === 0 ? `Plan #${outcome.planId} is committed and queued, with no cards of its own.` : `Plan #${outcome.planId} is committed and queued, with cards ${outcome.taskIds.map((taskId) => `#${taskId}`).join(', ')}: cards with no dependency are queued, and the hub queues each of the rest once every card it waits on reaches the dependency gate.`}${outcome.unassigned.length === 0 ? '' : ` Cards ${outcome.unassigned.map((taskId) => `#${taskId}`).join(', ')} name you as owner and are unassigned, since only a lead assigns a card and only to an agent it leads: nobody can start them until the owner or your lead assigns each to an agent.`} The owner approved the whole draft before it committed, so the plan is approved and nothing in it is held: its queued cards can be accepted now. This session is committed.`;
    default:
      return '';
  }
};

// What the strategic and experiment questions show (S3's lessons, E1's parent line), or null for
// any other kind.
const strategicShownText = (shown: PlanShown): Array<string> | null => {
  if (shown.kind === 'lessons') {
    return shown.lessons.length === 0
      ? ['Lessons to mark: none; answer "lessons": [].']
      : [
          'Lessons to mark, each consulted or notApplicable:',
          ...shown.lessons.map(
            (lesson) =>
              `- lessonId ${lesson.id} (${lesson.status}): ${lesson.class}; applies when ${lesson.appliesWhen}`,
          ),
        ];
  }
  if (shown.kind === 'parentLine') {
    return [
      `Parent plan #${shown.planId} "${escapePromptText(shown.title)}", line ${shown.line.key}: ${shown.line.goal}`,
      `Entry condition: ${shown.line.entry}`,
      `Exit criteria: ${shown.line.exit.join('; ')}`,
      `The parent's biggest unknown (S4): ${shown.unknown ?? 'none named'}`,
      `The parent's binding constraint (S4): ${shown.constraint ?? 'none named'}`,
    ];
  }
  return null;
};

const shownText = (shown: PlanShown | null): Array<string> => {
  if (shown === null) return [];
  if (shown.kind === 'unavailable') return [`Cannot show what this question needs: ${shown.why}`];
  const strategic = strategicShownText(shown);
  if (strategic !== null) return strategic;
  if (shown.kind === 'overlap') {
    return shown.flags.length === 0
      ? ['Similar open plans: none flagged; answer {"calls": []}.']
      : [
          'Similar open plans, each needing a call:',
          ...shown.flags.map(
            (flag) =>
              `- planId ${flag.planId} "${escapePromptText(flag.title)}" (shares: ${flag.shared.join(', ')})`,
          ),
        ];
  }
  if (shown.kind === 'lenses') {
    return shown.lenses.length === 0
      ? [
          'Verifier lenses on offer: none (no allowed verifier agent carries a lens); give every card an empty list.',
        ]
      : [
          'Verifier lenses on offer, each with the allowed agents that carry it:',
          ...shown.lenses.map((entry) => `- ${entry.lens}: ${entry.agents.join(', ')}`),
        ];
  }
  if (shown.kind === 'docs') {
    return [
      ...(shown.candidates.length === 0
        ? ['Docs that mention a path the O9 cards touch: none found.']
        : [
            'Docs that mention a path the O9 cards touch (from the default branch), each with what it mentions:',
            ...shown.candidates.map(
              (doc) =>
                `- ${doc.path}: ${doc.mentions.slice(0, 5).join(', ')}${doc.mentions.length > 5 ? `, and ${doc.mentions.length - 5} more` : ''}`,
            ),
          ]),
      ...(shown.note === null ? [] : [endSentence(shown.note)]),
      shown.docsVerifiers.length === 0
        ? 'No allowed verifier carries the docs lens: the docs card is verified by its leader.'
        : `The docs card is checked by the allowed verifiers carrying the docs lens: ${shown.docsVerifiers.join(', ')}.`,
    ];
  }
  if (shown.kind !== 'parked') return [];
  return shown.entries.length === 0
    ? ['Parked board cards for these areas: none; answer {"marks": []}.']
    : [
        'Parked board cards for these areas, each needing a mark (name each as listed):',
        ...shown.entries.map((entry) => `- ${entry}`),
      ];
};

const sessionText = (session: PlanSessionView): Array<string> => [
  `Plan session ${session.id}: ${SEQUENCE_NAMES[session.sequence]} questions, ${session.status}, version ${session.version}.${session.routedTo === null ? '' : ` Routed to ${session.routedTo}.`}${session.taskId === null ? '' : ` Card #${session.taskId}.`}${session.planId === null ? '' : ` Plan #${session.planId}.`}`,
  ...(session.awaiting === null
    ? []
    : [
        `It waits on the owner's answer to card #${session.awaiting.taskId}, the ${WAIT_TEXT[session.awaiting.on]} (${session.awaiting.key}); you are woken when it comes.`,
      ]),
  ...(session.answers.length === 0
    ? []
    : [
        'Answers:',
        ...session.answers.map(
          (answer) =>
            `- ${answer.questionKey} ${answer.status} at ${answer.answeredAt}${answer.revisedAt === null ? '' : `, changed ${answer.revisedAt}`}${answer.note === null ? '' : ` (${answer.note})`}: ${answer.answer === null ? 'no answer' : JSON.stringify(answer.answer)}`,
        ),
      ]),
  ...(session.open.length === 0 ? [] : [`Still needed: ${session.open.join(', ')}.`]),
  ...(session.route === null ? [] : [`The answers so far route to: ${session.route}.`]),
  ...(session.current === null
    ? []
    : [
        `Current question ${session.current.key} (${session.current.title}): ${session.current.ask}`,
        `Answer shape: ${session.current.shape}`,
        ...drawnText(session.current.drawsOn),
        ...shownText(session.current.shown),
        `Answer with plan_answer: planSessionId ${session.id}, questionKey "${session.current.key}", answer.`,
      ]),
];

const stepText = (step: PlanStep, holdsAbandon: boolean): ToolText =>
  toolText(
    [
      ...(step.refused === null ? [] : [`Refused: ${step.refused}`]),
      ...step.outcomes.map((outcome) => outcomeText(outcome, step.session, holdsAbandon)),
      ...sessionText(step.session),
    ].join('\n'),
    step.refused !== null,
  );

const startInput = {
  parentPlanId: id
    .optional()
    .describe(
      'A strategic plan whose line of effort this session plans the child of (read_board lists the plans and their ids); give it with lineKey, or leave both out to plan new work',
    ),
  lineKey: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe(
      "The line's key, as the strategic plan's S7 named it (its execution paragraph lists them); given with parentPlanId",
    ),
};

export const planStartTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof startInput>> =>
  tool('plan_start', planStartDescription(holdsAbandon), startInput, async (input) => {
    try {
      if ((input.parentPlanId === undefined) !== (input.lineKey === undefined)) {
        return toolText('Start refused: give parentPlanId and lineKey together, or neither', true);
      }
      return stepText(
        await ops.planStart(
          input.parentPlanId === undefined || input.lineKey === undefined
            ? undefined
            : { parentPlanId: input.parentPlanId, lineKey: input.lineKey },
        ),
        holdsAbandon,
      );
    } catch (error) {
      return failure('Start refused', error);
    }
  });

export const planAnswerTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof answerInput>> =>
  tool('plan_answer', planAnswerDescription(), answerInput, async (input, extra) => {
    try {
      return stepText(await ops.planAnswer(input, signalOf(extra)), holdsAbandon);
    } catch (error) {
      return failure('Answer refused', error);
    }
  });

export const planDeferTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof keyed>> =>
  tool('plan_defer', PLAN_DEFER_DESCRIPTION, keyed, async (input) => {
    try {
      return stepText(await ops.planDefer(input), holdsAbandon);
    } catch (error) {
      return failure('Defer refused', error);
    }
  });

export const planRevisitTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof keyed>> =>
  tool('plan_revisit', PLAN_REVISIT_DESCRIPTION, keyed, async (input) => {
    try {
      return stepText(await ops.planRevisit(input), holdsAbandon);
    } catch (error) {
      return failure('Revisit refused', error);
    }
  });

const abandonInput = {
  planSessionId: id.describe(SESSION),
  reason: z
    .string()
    .min(1)
    .max(TEXT_MAX)
    .describe('Why the session ends, written on the card it closes'),
};

export const planAbandonTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof abandonInput>> =>
  tool('plan_abandon', PLAN_ABANDON_DESCRIPTION, abandonInput, async (input) => {
    try {
      return stepText(await ops.planAbandon(input), holdsAbandon);
    } catch (error) {
      return failure('Abandon refused', error);
    }
  });

export const planStatusTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof statusInput>> =>
  tool('plan_status', PLAN_STATUS_DESCRIPTION, statusInput, async ({ planSessionId }) => {
    try {
      if (planSessionId !== undefined) {
        return stepText(await ops.planStatus(planSessionId), holdsAbandon);
      }
      const sessions = await ops.planList();
      return toolText(
        sessions.length === 0
          ? 'You have no open or waiting planning sessions; plan_start opens one.'
          : [
              'Your open and waiting planning sessions:',
              ...sessions.map(
                (session) =>
                  `- planSessionId ${session.id}: ${SEQUENCE_NAMES[session.sequence]}, ${session.status}${session.current === null ? '' : `, current question ${session.current.key}`}${session.open.length === 0 ? '' : `, still needed ${session.open.join(', ')}`}`,
              ),
            ].join('\n'),
      );
    } catch (error) {
      return failure('Status refused', error);
    }
  });

const PLAN_REVISE_PARENT_DESCRIPTION = `Reopen an answer of a strategic plan that an experiment round proved wrong, from the round's decision card. Name the decision card (taskId: the round's plan lists its cards; read_board shows them), the parent's question the test proved wrong (questionKey: S1 the intent and target, S2 the constraints, S3 the evidence, S4 what drives the plan, S5 the objective and measures, S6 the positioning, S7 the lines of effort) and the finding (up to ${REVISE_CAPS.finding} characters: what the test showed, with its numbers). Only the card's assignee, an agent that leads the assignee, or, while the card is unassigned, the agent that planned the round may call it, and only on the decision card of an experiment round that is not cancelled; any other card is refused. In one write it: reopens the answer on the parent plan, keeping the old answer in the plan's record with the finding and raising the plan's revision and version, and says so in the plan's command and signal paragraph; flags every child plan of the parent that is neither done nor cancelled (in its situation paragraph) and every open card on those plans (in its notes), since they were built on the old answer; and files a card for the owner on the parent plan, blocked on them, with the finding as its blocked reason. It does not answer the question again, change the parent's lines or cards, or move the decision card: re-answering is the owner's (they edit the plan, or a new strategic plan supersedes it), and the decision card is finished with move_task as any card is. The same question can be reopened again by another round. Answers at once with the parent plan, its new revision, the plans and cards flagged and the owner's card; the owner's answer arrives on that card, and does not wake you.`;

const reviseInput = {
  taskId: id.describe("The round's decision card, by its id"),
  questionKey: z
    .enum(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'])
    .describe("The parent plan's question the test proved wrong"),
  finding: z
    .string()
    .min(1)
    .max(REVISE_CAPS.finding)
    .describe('What the test showed that makes the answer wrong, with its numbers'),
};

export const planReviseParentTool = (ops: HubOps): ReturnType<typeof tool<typeof reviseInput>> =>
  tool('plan_revise_parent', PLAN_REVISE_PARENT_DESCRIPTION, reviseInput, async (input) => {
    try {
      const revised = await ops.planReviseParent(input);
      return toolText(
        [
          `Plan #${revised.parentPlanId}'s ${revised.questionKey} is reopened, now at revision ${revised.revision}; the old answer is kept in its record.`,
          revised.flaggedPlans.length === 0
            ? 'No open child plan was built on it.'
            : `Flagged child plans: ${revised.flaggedPlans.map((planId) => `#${planId}`).join(', ')}; flagged cards: ${revised.flaggedCards.length === 0 ? 'none' : revised.flaggedCards.map((taskId) => `#${taskId}`).join(', ')}.`,
          `The owner is told on card #${revised.ownerCard}.`,
        ].join(' '),
      );
    } catch (error) {
      return failure('Revise refused', error);
    }
  });
