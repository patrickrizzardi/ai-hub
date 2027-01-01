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
import { RAPID_CAPS, SPIKE_TIME_BOX_MAX } from '../../../../shared/planning/rapid';
import { LARGE_AGENTS, LARGE_AREAS } from '../../../../shared/planning/route';
import {
  BANK_GROUPS,
  CHALLENGE_MIN_WORDS,
  CITED_MAX,
  PROBES,
} from '../../../../shared/planning/brainstorm';
import { questionsIn } from '../../../../shared/planning/sequences';
import { OWNER_READS } from '../../../../shared/ownerText';
import { BOARD_TITLE_MAX, INTENT_READING_CAPS } from '../../../../shared/validation/Board';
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
import { bankLines } from './planBankText';
import { REVISE_CAPS } from '../../planning/revise';
import { discussFirstField, discussFirstResult, discussWordsOf } from './discussFirst';
import { endSentence, failure, reasonField, signalOf, toolText } from './contract';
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

const planStartDescription = (): string =>
  `Open a guided planning session for a piece of work: it asks the planning questions one at a time, checks each answer, and writes a plan, or one card, from them. It first asks the brainstorm (${PROBE_LIST}): six questions for the owner, each answered in the owner's own words and followed by your own challenge (plan_answer says how). Then the routing questions (${keysOf('routing')}; R7 only when the route is one the hub has no questions for) route the work. One area, one agent, no unknowns and nothing hard to undo becomes one card on the board with no plan. Anything bigger goes on to the rapid operational questions (${keysOf('rapid')}): O1 creates the plan row, and once the owner approves the whole draft at O14 the plan commits, writing every paragraph and putting its cards on the board. That approval is the owner's only one: the committed plan is approved, no approval card is filed, and its queued cards can be accepted at once; a note on the draft reopens a question and never cancels the plan. The session waits on the owner at four checkpoints: the intent read-back (O4), the unknowns and spikes (O7), the approach pick (O8) and the whole draft (O14; S8 for a strategic plan, E8 for an experiment round). A goal (R1 kind goal: a number to reach by a date) goes on to the strategic questions (${keysOf('strategic')}), which commit a parent plan with its lines of effort and no cards once the owner approves the draft at S8. The intent, constraints and measures come from the owner: S1 quotes the owner or waits on their approval, and so does S2's spend cap, which you never set yourself. The cap is the strategic plan's own, for the product it grows; no cap is stored elsewhere, and amount 0 means no paid spend. Each experiment round's cost, with what the plan and its other rounds have committed, must fit under it. Each line's child plan is planned later: call plan_start with parentPlanId (the strategic plan's id) and lineKey (the line's key from its S7). That is refused when the strategic plan is done or cancelled, or still awaits the owner's approval on a card (only a plan committed before the draft review became their approval can; read_board shows a plan's approval); when the line is neither yours nor an agent's you lead; when a line it comes after has no done child plan; and when the line has another child open (a planning session open or waiting, or a child plan neither done nor cancelled). An experiment line opens on the experiment questions (${keysOf('experiment')}), with no brainstorm (the owner answered it for the parent), and commits the child plan and its round's cards once the owner approves the round at E8: the parent's approval approved no round. A rapid line opens on the brainstorm and the routing questions and always goes on to the rapid ones (unless R7 is asked and answered abandon); its O4 names that parent and line. Every rapid operational plan, started on a line or not, answers at O4 whether it belongs under a strategic plan: a parent and one of its lines, or none with a reason, and a plan committed on a line is listed in that line of the parent. Every plan belongs to a project: a rapid or strategic plan to your session's project, an experiment line's plan to its strategic plan's. While the session is in no project, the routing answer that would go on to the rapid or strategic questions is refused with nothing saved (change_project moves the session, from your next message; then answer again), and so is the answer that creates the plan (O1, or the last strategic answer) if the session has moved to no project since; the single-card route needs no project. The routes the hub has no questions for are an unclear problem or several deliverables (strategic planning), large work (${LARGE_AREAS} areas or ${LARGE_AGENTS} agents or more) that is hard to undo (MDMP), and otherwise a question (research), a simulation (simulation) or a campaign (marketing): the session records the route and asks R7, to plan it with rapid operational instead or abandon, which ends the session abandoned with the route recorded and nothing made.`;

const BRAINSTORM_TEXT = `Brainstorm probes and the owner's question bank take the owner's words, never yours (the question shows the four shapes). A quote is found the way R3 finds one; the challenge is your own pushback, at least ${CHALLENGE_MIN_WORDS} words, kept as yours, and a quote with no challenge is refused; a proposal is about three sentences at most. The bank (${BANK_LIST}) is optional: answer any by key, any number, at any point; answering again replaces it. Later questions copy the owner's brainstorm words (O5 and S5 owner, O11 and S2 ownerOutOfScope and ownerConstraints): up to ${CITED_MAX} passages of at least ${MIN_QUOTE_WORDS} words, found word for word in that answer (only whitespace may differ); while a probe holds your accepted opinion or no answer, its field takes nothing. An O9 card touching a path the owner's B4 answer names is refused.`;

const QUOTE_TEXT = `R3's quote: at least ${MIN_QUOTE_WORDS} of the owner's own words, found exactly (only whitespace may differ, starting and ending on word boundaries) in one message block the owner typed in one of their own sessions, in a message that opened a turn: the message that started your current turn counts (the hub holds it until it is stored), and so does any message that started an earlier turn, but one sent into a turn already running does not. Text from another agent's session, a subagent, a background task's notification, a compaction summary or a block the hub wrapped never counts, even inside a message that also holds the owner's words, and nothing counts from a stored message that carries several messages (the first message of a turn an interrupt started while earlier messages were undelivered, or a resume started with messages held while the session was paused). Only the newest ${QUOTE_CANDIDATES} owner messages holding the quote's longest word are searched; words the owner typed on a brainstorm card count too.`;

const planAnswerDescription = (): string =>
  `Answer a question of one of your planning sessions: the current one, or one you deferred, named by its key. ${CAPS}. The hub checks it before saving: a refused answer saves nothing and the refusal says why and shows the question again; a passing answer is saved. A question already answered is refused (plan_revisit reopens it), and so is one not asked yet. A spike's or card's key is a letter followed by up to 31 letters, digits, _ or -. ${BRAINSTORM_TEXT} ${QUOTE_TEXT} Routing: R2 has up to ${DELIVERABLES_MAX} deliverables, and each exit test's does names an action in at least ${MIN_ACTION_WORDS} words. R4 takes up to ${AREAS_MAX} areas and 1 to ${AGENTS_MAX} agents; every path must exist in the workspace of your session's project, relative to the repository root, unless the work will create it: give it as {"path": "...", "new": true}, which is refused when the path exists already (new goes with a path, not a system) and works in a repository with no commits; a path with a . or .. segment, a backslash or a leading / is refused, and so is a symlink resolving outside the workspace; a session whose project workspace is not ready may name systems only, or move with change_project. R5 takes up to ${HARD_TO_UNDO_MAX} items and R6 up to ${UNKNOWNS_MAX} unknowns with up to ${SEARCHED_MAX} searches each: a list, or none: true; an empty list is refused, and R6's none: true needs searched too. Rapid operational: O1 creates the plan row in your session's project (refused, saving nothing, while the session is in no project); O1 takes up to ${C.overlapCalls} calls, O2 up to ${C.parkedMarks} marks, O3 up to ${C.situationItems} items (at least one; a path marked new: true counts). O3 and O9 paths follow R4's rule (an O9 card's new path has no line range). O4 answers whether the plan belongs under a strategic plan, and is refused unless it gives exactly one of: parentPlanId with lineKey, a committed strategic plan of the owner's (the question shows them) and one of its lines, which must be open for your child plan by the checks plan_start makes (and again when the plan commits, which refuses and reopens O4 if the line was taken meanwhile; a session plan_start opened on a line must name that line), with the parent's intent and its own parent's word for word in carriedIntent (up to ${C.carriedIntents}); a plan with no intent paragraph requires nothing for it; or noParentReason, one sentence on why no strategic plan has this work as a line (stored on the plan). A committed plan keeps its parentPlanId and lineKey, and the parent lists it under that line; reading takes up to ${INTENT_READING_CAPS.reading} characters, unsure up to ${INTENT_READING_CAPS.unsure} questions of up to ${INTENT_READING_CAPS.unsureItem} each. O5 takes up to ${C.measures} measures, O6 up to ${C.seams} seams, O7 up to ${C.spikes} spikes each with 1 to ${C.exitQuestions} exit questions and a time box of 1 to ${SPIKE_TIME_BOX_MAX} minutes, O8 up to ${C.approaches} approaches. O9 takes up to ${C.cards} cards, each touching 1 to ${C.cardTouches} areas (more is refused: split it) and holding up to ${C.cardLinks} spike waits, dependencies and parked entries; every owner (O7's too) is an agent id, yours or one of an agent you lead (view_org shows ids); dependencies have no loops; a card's hardToUndo is an R5 item's number from 1. O11 takes up to ${C.supportItems} items and O12 up to ${C.cardLenses} lenses a card. The last routing answer routes the work: for a single card the hub creates it in the backlog as your card, unassigned, in your session's project, its title clipped to ${BOARD_TITLE_MAX} characters, with the exit test as its acceptance check and the steps work and right, and the session is committed. O14 on a rapid draft is refused while the commit's checks across answers would fail. The owner's approval of the whole draft (O14) commits a plan: the checks run again first (an answer that no longer fits the others is reopened with why, and nothing commits until it is answered again); then each spike and card becomes a card of the plan, assigned to its owner when that is an agent you lead and unassigned when it is you (only a lead assigns a card, and only to an agent it leads, so a card you own waits until the owner or your lead assigns it, and a queued card is started only by its assignee with accept_task), plus a docs card unless O13 answered none. Cards with no dependency are queued and the rest wait in the backlog until every card they wait on reaches the dependency gate; a ranBefore card is created already finished. The plan is written approved with nothing held, so its queued cards can be accepted at once, and the reply lists the cards made. While a plan O1 called finishFirst is neither done nor cancelled the commit is held: when the owner moves that plan to done or cancelled the hub wakes the run that started the session (no watch is placed); then plan_status commits. The whole call is refused after you filled discussFirst, until the owner replies.`;

const PLAN_DEFER_DESCRIPTION = `Skip the current question of one of your planning sessions for now: it stays needed, and the session moves on to the next question that is not built on it. Answer it later with plan_answer and its key; a sequence does not finish (no card made, no plan committed) while a question it needs is deferred. Only the current question can be deferred; a question from the owner's bank is optional and never deferred (leave it unanswered). Answers at once with the next question, or with no current question when every open question is deferred or waits on one that is.`;

const PLAN_REVISIT_DESCRIPTION = `Reopen an answered or deferred question of one of your planning sessions. Reopened questions are asked again in order, earliest first, each once what it is built on stands; answer each with plan_answer. Only questions of the sequence the session is on can be revisited: once the brainstorm has moved the session on to routing its answers are settled, and once routing has moved it on to the rapid questions a routing answer is settled; changing one takes a new session with plan_start. A question not answered or deferred yet, or already reopened, is refused, and so is one from the owner's bank (answer it again with plan_answer). A revisited question that goes to the owner (a probe sent on a card, O4, O7, O8, the review) goes to them again when you answer it. Answers at once with the session and its current question.`;

const PLAN_ABANDON_DESCRIPTION = `End one of your planning sessions without committing it, at any question, including while it waits on a card: the way out when the plan should not go ahead, such as after the owner rejects R5's items. If the owner has already answered the card the session waits on, that answer is taken in first (an approval closes the card done); otherwise the hub cancels the card with your reason. The plan row the session created (from O1 on) is cancelled when it has not been started (still in backlog or queued: a plan the owner moved on is theirs) and the only cards on it are the approval cards this session filed, which the hub records itself, so a card you put on the plan counts as another card whatever its notes say; a plan that was started or has any other card on it is kept, and the reply says so. An approval card of this session still open (moved by someone who could not decide it) is cancelled with the plan. Nothing else is deleted: the answers stay readable with plan_status. A committed session's plan and cards belong to the board and are changed with the board tools. Abandoning at R7 with plan_answer also ends a session abandoned, and records the route; this records none.`;

const PLAN_STATUS_DESCRIPTION = `Show where one of your planning sessions stands, and do what is due on it, or list your open ones. With planSessionId it shows the session's sequence and status, every answer with its time, status and why it was reopened, what is still needed, the route the answers point to, the current question with what the hub shows with it, while it is open the bank questions not yet answered (key and text, one line each), the card routing made or the plan row the session writes, and the card it waits on. It also does what is due: it takes in the owner's answer to the card the session waited on, then finishes a sequence whose questions are all answered, which moves the brainstorm on to routing, ends routing at a card it creates, moves the session to the rapid questions, abandons it at R7, or commits a plan with its cards (the checks across answers run again first, and a commit held on a finishFirst plan is retried). A committed plan's cards are listed in the reply of the call that committed it, and read_board shows them after. Leave planSessionId out to list your open and waiting sessions, newest first, up to 20, which changes nothing.`;

const id = z.number().int().positive();

const keyed = {
  planSessionId: id,
  questionKey: z.string(),
};

const answerInput = {
  ...keyed,
  discussFirst: discussFirstField(
    'Filled, this answer is stopped: nothing is saved and no card or chat question is made.',
  ),
  answer: z
    .record(z.string(), z.unknown())
    .describe(
      `The answer, a JSON object in the shape the question shows. The text in it that the owner reads: ${OWNER_READS}`,
    ),
};

const statusInput = {
  planSessionId: id.optional(),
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
  if (shown.kind === 'strategicParents') {
    return shown.plans.length === 0
      ? [
          'Strategic plans you could name as the parent: none open. Answer with noParentReason, and say why this work has no strategic plan.',
        ]
      : [
          'Strategic plans you could name as the parent, each with its lines (a line already planned or being planned may refuse a new child):',
          ...shown.plans.flatMap((plan) => [
            `- plan #${plan.planId} "${escapePromptText(plan.title)}"`,
            ...plan.lines.map(
              (line) =>
                `  - line ${line.key}, owner agent ${line.owner}: ${escapePromptText(line.goal)}${line.childPlanIds.length === 0 ? '' : ` (child plans ${line.childPlanIds.map((childId) => `#${childId}`).join(', ')})`}`,
            ),
          ]),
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
          'Verifier lenses on offer: none (no allowed verifier agent carries a lens); give every card an empty list with noneBecause.',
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

const stepText = (
  step: PlanStep,
  holdsAbandon: boolean,
  closingLines: ReadonlyArray<string> = [],
): ToolText =>
  toolText(
    [
      ...(step.refused === null ? [] : [`Refused: ${step.refused}`]),
      ...step.outcomes.map((outcome) => outcomeText(outcome, step.session, holdsAbandon)),
      ...sessionText(step.session),
      ...closingLines,
    ].join('\n'),
    step.refused !== null,
  );

const startInput = {
  parentPlanId: id
    .optional()
    .describe(
      'A strategic plan whose line of effort this session plans the child of (read_board lists plan ids); required with lineKey. Leave both out to plan new work, which is refused if only one is sent: the session is then asked at O4 whether the plan belongs under a strategic plan',
    ),
  lineKey: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe(
      "The line's key as the strategic plan's S7 named it (its execution paragraph lists them); required with parentPlanId",
    ),
};

export const planStartTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof startInput>> =>
  tool('plan_start', planStartDescription(), startInput, async (input) => {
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
      const { discussFirst, ...answer } = input;
      const words = discussWordsOf(discussFirst);
      if (words !== null) {
        return await discussFirstResult(ops, 'mcp__hub__plan_answer', words);
      }
      return stepText(await ops.planAnswer(answer, signalOf(extra)), holdsAbandon);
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
  planSessionId: id,
  reason: reasonField({
    max: TEXT_MAX,
    describe: 'Why the session ends; written on the card it closes',
  }),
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
        const step = await ops.planStatus(planSessionId);
        return stepText(step, holdsAbandon, bankLines(step.session));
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

const PLAN_REVISE_PARENT_DESCRIPTION = `Reopen an answer of a strategic plan that an experiment round proved wrong, from the round's decision card. Only the card's assignee, an agent that leads the assignee, or, while the card is unassigned, the agent that planned the round may call it, and only on the decision card of an experiment round that is not cancelled. In one write it reopens the answer on the parent plan, keeping the old answer in the plan's record with the finding, raising the plan's revision and version and saying so in its command and signal paragraph; flags every child plan of the parent that is neither done nor cancelled (in its situation paragraph) and every open card on those plans (in its notes), since they were built on the old answer; and files a card for the owner on the parent plan, blocked on them, with the finding as its blocked reason. It does not answer the question again, change the parent's lines or cards, or move the decision card (move_task): re-answering is the owner's, by editing the plan or superseding it with a new strategic plan. The same question can be reopened again by another round. Answers at once with the parent plan, its new revision, the plans and cards flagged and the owner's card; the owner's answer arrives on that card and does not wake you.`;

const reviseInput = {
  taskId: id.describe(
    "The round's decision card (the round's plan lists its cards; read_board shows them)",
  ),
  questionKey: z
    .enum(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'])
    .describe(
      "The parent plan's question the test proved wrong: S1 the intent and target, S2 the constraints, S3 the evidence, S4 what drives the plan, S5 the objective and measures, S6 the positioning, S7 the lines of effort",
    ),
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
