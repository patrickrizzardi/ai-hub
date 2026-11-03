import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  AGENTS_MAX,
  AREAS_MAX,
  DELIVERABLES_MAX,
  HARD_TO_UNDO_MAX,
  SEARCHED_MAX,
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
import {
  BUDGET_MAX,
  dependencyReasons,
  RAPID_CAPS,
  SPIKE_TIME_BOX_MAX,
} from '../../../../shared/planning/rapid';
import { LARGE_AGENTS, LARGE_AREAS } from '../../../../shared/planning/route';
import { questions, questionsIn } from '../../../../shared/planning/sequences';
import type { SequenceName } from '../../../../shared/planning/sequences';
import type {
  PlanOutcome,
  PlanSessionView,
  PlanShown,
  PlanStep,
  PlanWait,
} from '../../../../shared/validation/PlanSession';
import { TITLE_MAX } from '../../planning/steps';
import { endSentence, failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * plan_start, plan_answer, plan_defer, plan_revisit, plan_abandon and plan_status: an agent's guided planning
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

const CAPS = `Text fields hold up to ${TEXT_MAX} characters, names and titles up to ${SHORT_TEXT_MAX}`;

const C = RAPID_CAPS;

// Which questions are built on which, from sequences.ts dependsOn.
const BUILT_ON = questions
  .filter((question) => question.dependsOn.length > 0)
  .map((question) => `${question.key} on ${question.dependsOn.join(', ')}`)
  .join('; ');

// What a planner does when O1 is turned down: answer it again, and end the session when it holds
// plan_abandon; a planner without the tool is told the owner can attach it.
const overlapRedo = (holdsAbandon: boolean): string =>
  holdsAbandon
    ? 'call the flagged plans again, or end the session with plan_abandon when the plan should not go ahead'
    : 'answer O1 again; stopping instead needs plan_abandon, which is not attached to you and which the owner can attach';

const waitRedo = (on: PlanWait, holdsAbandon: boolean): string =>
  ({
    intent: 'R3 is reopened: quote the owner, or propose again.',
    overlap: `O1 is reopened: ${overlapRedo(holdsAbandon)}.`,
    command: 'O12 is reopened: quote the leader, or propose stop rules again.',
  })[on];

const planStartDescription = (holdsAbandon: boolean): string =>
  `Open a guided planning session for a piece of work and get its first question. The session asks the routing questions one at a time (${keysOf('routing')}; R7 only when the route is one the hub has no questions for), checks each answer, and routes the work. One area, one agent, no unknowns and nothing hard to undo becomes one card on the task board with no plan. Anything bigger goes on to the rapid operational questions (${keysOf('rapid')}; O7 only when R6 lists unknowns or O6 an unproven seam): O1 creates the plan row, the answers after it fill it, and the last answer commits it, writing every paragraph and putting its cards on the board. The routes the hub has no questions for: an unclear problem or several deliverables (strategic planning), large work (${LARGE_AREAS} areas or ${LARGE_AGENTS} agents or more) that is hard to undo (MDMP), and otherwise a question (research), a simulation (simulation) or a campaign (marketing). For those the session records the route and asks R7: plan it with rapid operational instead, or abandon, which ends the session abandoned with the route recorded and nothing made. Answers at once with the session's planSessionId and the first question. The session is stored and belongs to your agent: only runs of your agent can continue it, in this run or a later one. plan_answer answers, plan_defer skips a question for now, plan_revisit goes back, ${holdsAbandon ? 'plan_abandon ends a session you will not finish' : 'a session you will not finish stays open, since you do not hold plan_abandon (the owner can attach it)'}, plan_status reads where a session is. A session cannot be deleted.`;

const planAnswerDescription = (holdsAbandon: boolean): string =>
  `Answer a question of one of your planning sessions: the current one, or one you deferred, named by its key. A question built on others (${BUILT_ON}) is not asked, and is refused by key, until those stand. Answering a question reopens any answer built on it. The answer is a JSON object in the shape the question shows; ${CAPS}; a spike's or card's key is a letter followed by up to 31 letters, digits, _ or -. The hub checks it before saving anything. Routing: R2 has up to ${DELIVERABLES_MAX} deliverables, and each exit test's does names an action in at least ${MIN_ACTION_WORDS} words. R3: a quote must be at least ${MIN_QUOTE_WORDS} of the owner's own words, found exactly (only whitespace may differ, starting and ending on word boundaries) in one message block the owner typed in one of their own sessions, in a message that opened a turn: the message that started the turn you are in counts (the hub holds it until it is stored), and so does any message that started an earlier turn, but one sent into a turn that was already running does not; text from another agent's session, a subagent, a background task's notification, a compaction summary or a block the hub wrapped never counts, even inside a message that also holds the owner's words; nothing counts from a stored message that carries several messages (the first message of a turn an interrupt started while earlier messages were still undelivered, or a resume started with messages held while the session was paused), since it records one sender for all of them; and only the newest ${QUOTE_CANDIDATES} owner messages holding the quote's longest word are searched. A proposal instead files a card "Approve intent: ..." blocked on the owner, the proposal written by the hub as its blocked reason, and the session waits until they answer (you are woken with the answer; then call plan_status): Approved makes it the intent; Rejected with a note reopens R3 with the note; any other move withdraws it and reopens R3. R4: up to ${AREAS_MAX} areas and 1 to ${AGENTS_MAX} agents; every path must exist in the workspace of your session's project, relative to the repository root; a path with a . or .. segment, a backslash or a leading / is refused, and so is one that is a symlink resolving outside the workspace; a session whose project workspace is not ready may name systems only, or move with change_project. R5 (up to ${HARD_TO_UNDO_MAX} items) and R6 (up to ${UNKNOWNS_MAX} unknowns, each with up to ${SEARCHED_MAX} searches): a list, or none: true; an empty list is refused. R5 counts as hard to undo anything that changes or deletes existing data (a migration that rewrites, drops or retypes stored rows or columns, a backfill that rewrites values rows already hold, deletes), money and a published external API; a schema change that only adds, filling a newly added column with its default or a computed value (part of the add), and a validation schema change are not. Each R6 unknown is a question ending in ? that lists where you searched and what for; none: true needs searched too (up to ${SEARCHED_MAX} entries, where docs, code, plans, spikes or parked and what for), the evidence that nothing is unknown, and is refused without it. R7: rapid or abandon. Rapid operational: O1 calls every plan the hub flagged (of the newest ${OVERLAP_CANDIDATES} open plans of your project, the ones sharing at least ${OVERLAP_MIN_SHARED} and ${Math.round(OVERLAP_MIN_SHARE * 100)}% of this plan's words, at most ${OVERLAP_MAX_FLAGS}, the closest first), at most one superseded; the plan row is created with the first O1 answer. When anything was flagged, the calls go on a card, written by the hub as its blocked reason, and the session waits for the answer. With a lead, the card is blocked on your lead and the hub wakes the lead: every running session of a lead (and the run that dispatched you, when it is a lead's) watches the card and is woken; with none running, the hub wakes ONE lead, your nearest, through its latest work session in your project (a consult or brief session is never the one woken; an idle one resumes, a paused one is sent the message when resumed), and starts a new session for it in your project, opened with a message naming the card, when it has no work session there. The owner is never woken by starting a run: with no lead, the card waits for them as below. The reply and plan_status say which wake happened, and if starting the lead's session failed, that the card waits for your lead's next run. Moved to inProgress by your lead or the owner confirms; any other move by either of them rejects with their reason, reopens O1 and ends the card cancelled (${overlapRedo(holdsAbandon)}); a move by anyone else, you included, confirms nothing and reopens O1. With no seat leading you, the card is blocked on the owner: Approved confirms and closes the card done; Rejected with a note reopens O1 with the note and closes the card done, the owner's answer being given; any other move withdraws the calls, reopens O1 and leaves the card where it was put. O2 marks every listed parked-ledger entry (up to ${C.parkedMarks}). O3 (up to ${C.situationItems} items) and O9 paths must exist like R4's. O4's parent plan (parentPlanId: read_board lists the plans and their ids) must be one of the owner's plans, and its intent and its parent's must appear word for word in carriedIntent (up to ${C.carriedIntents}); a plan with no intent paragraph requires nothing for it. O5 needs a measure of effectiveness and one of performance (up to ${C.measures}). O6 needs at least one seam (up to ${C.seams}), each proven, unproven or notApplicable, and the sharedState line. O7: up to ${C.spikes} spikes, one for every R6 unknown and unproven seam, each with 1 to ${C.exitQuestions} exit questions ending in ? and a time box of 1 to ${SPIKE_TIME_BOX_MAX} minutes. O8 needs one approach, at least two with tradeoffs when R5 is not none (up to ${C.approaches}), and the pick among them. O9: up to ${C.cards} cards; every owner (O7's too) is an agent id, yours or one of an agent you lead (view_org shows your org and the agents' ids); each card touches 1 to ${C.cardTouches} areas (more is refused: split it), and has up to ${C.cardLinks} spike waits, dependencies and parked entries; every dependency names a card and its reason (${dependencyReasons.join(', ')}); dependencies have no loops; two cards touching the same path depend on each other or are split; every spike blocks a card; every fired parked entry is taken on by a card; a card's hardToUndo names an R5 item by its number from 1 (one R5 does not have is refused) and makes the card high-risk. O10 needs 1 to ${C.acceptanceChecks} checks for every card, each {"command": "..."} (a plain string is a command too) or {"human": "..."}; the hub runs every command when the card is moved to done (sh in the project workspace, no network, the project read-only, a 10 minute limit, exit 0 passes), and a human check or a high-risk card waits on the owner's approval once the commands pass. O11 needs the budget in minutes (1 to ${BUDGET_MAX}; costUsd 0 to ${BUDGET_MAX}), up to ${C.supportItems} tools, environments and out-of-scope items, and each environment says how it is made fresh and thrown away. O12 needs one reviewer (up to ${C.reviewers}), up to ${C.triggers} triggers (left out: the defaults), and stop rules (up to ${C.stopRules}) in one of two forms, never both. Quoted (stopRules): each is at least ${MIN_QUOTE_WORDS} words found exactly in one message block the owner typed or your lead typed into this run, in a message that opened a turn and never in one that carries several messages (as for R3, the message that started this turn counts). Proposed (proposedStopRules, a list of texts): the stop rules are the leader's to set, so the proposal goes on a card, written by the hub as its blocked reason, to your leader, who is your lead when you have one (woken as for O1: a running session, else its latest work session in your project, else a new session the hub starts for it; the reply and plan_status say which) and otherwise the owner (no run is started for them); the session waits and you are woken with the answer, then call plan_status. Your lead confirms by moving the card to inProgress and rejects by any other move with a reason (the card ends cancelled and O12 reopens with the reason); the owner confirms with Approved and rejects with Rejected and a note (the card ends done and O12 reopens with the note), and any other move by the owner withdraws the proposal and reopens O12; a move by anyone else confirms nothing. A confirmed proposal becomes the stop rules, recording who confirmed it and on which card. A refused answer saves nothing and comes back with why and the question again. A passing answer is saved with its time, and the answer is the next question. The last routing answer routes the work: for a single card, the hub creates it in the backlog as your card, unassigned, in your session's project, its title clipped to ${TITLE_MAX} characters, with the exit test as its acceptance check and the steps work and right, and the session is committed. The last rapid answer commits the plan. First the checks across answers run again (every unknown and unproven seam spiked, every spike blocking a card, every fired entry taken on, every dependency naming a card or spike that exists, every card checked); an answer that no longer fits the others is reopened with why, and nothing is committed until it is answered again. Then each spike and card becomes a card in the plan and your project, assigned to its owner when that is an agent you lead and left unassigned when it is you: only a lead assigns a card, and only to an agent it leads, so an agent cannot assign work to itself, and a queued card is started only by its assignee with accept_task. A card you own therefore waits, queued or in the backlog, until the owner or your lead assigns it to an agent; the reply lists those cards. A spike's card has its exit questions as its exit test and one answer line per exit question as its steps; a card has its acceptance checks, stored where its worker cannot edit them (only its lead or the owner can), an exit test the hub writes from them, its high-risk mark, and the steps work and right; each depends on the spikes it waits on and the cards it depends on. Cards with no dependency are queued together; the rest wait in the backlog, and the hub queues each once the last card it waits on reaches the dependency gate. Then the plan row gets every paragraph, the measures, the budget and status queued, and the reply lists the cards made. While a plan O1 called finishFirst is neither done nor cancelled, the commit is held: when the owner moves that plan to done or cancelled, the hub wakes the run that started the session with a message naming the session (no watch is placed, so the plan's card changes do not wake it); then plan_status commits. A question already answered is changed with plan_revisit first. Refused once the session is committed or abandoned, and while it waits on a card, until the answer comes: the next plan call takes it in.`;

const PLAN_DEFER_DESCRIPTION = `Skip the current question of one of your planning sessions for now: it stays needed, and the session moves on to the next question that is not built on it; the questions built on a deferred one, directly or through others (${BUILT_ON}), wait until it is answered. Answer it later with plan_answer and its key; a sequence does not finish (no card is made, no plan committed) while a question it needs is deferred. Only the current question can be deferred. Answers at once with the next question, or with no current question when every open question is deferred or waits on one that is. Refused once the session is committed or abandoned, and while it waits on a card, until the answer comes: the next plan call takes it in.`;

const PLAN_REVISIT_DESCRIPTION = `Reopen an answered or deferred question of one of your planning sessions, and every answer built on it, directly or through other answers (${BUILT_ON}). Reopened questions keep their old answer to read, and are asked again in order, earliest first, each once what it is built on stands; answer each with plan_answer. Only questions of the sequence the session is on can be revisited: once routing has moved the session on to the rapid questions, a routing answer is settled, and changing it takes a new session with plan_start. Answers at once with the session and its current question. Refused once the session is committed or abandoned, and while it waits on a card, until the answer comes: the next plan call takes it in.`;

const PLAN_ABANDON_DESCRIPTION = `End one of your planning sessions without committing it, at any question, including while it waits on a card: a lead's rejection of O1 as a duplicate, say, leaves no way on but another O1, and this is the way out. reason (required, up to ${TEXT_MAX} characters) says why; it is written on the card it closes. If the owner or your lead has already answered the card the session waits on, that answer is taken in first (an approval closes the card done), and the session then ends. If the card is still unanswered, the hub cancels it with your reason, and your lead's session stops watching it. The plan row the session created (from O1 on) is cancelled when it has not been started (still in backlog or queued: a plan the owner moved on is theirs) and the only cards on it are the confirmation cards this session filed, which the hub records itself, so a card you put on the plan counts as another card whatever its notes say; a plan that was started or has any other card on it is kept, and the reply says so. A confirmation card of this session still open (moved by someone who could not decide it) is cancelled with the plan. The reply names the card the session waited on and how it stands: cancelled, done, still open where someone moved it without a decision (on a plan that was kept), or gone. Nothing else is deleted: the answers stay readable with plan_status, and a committed session cannot be abandoned (its plan and cards are the board's, changed with the board tools). Answers at once. Refused for a session that is committed or abandoned already. An abandoned session cannot be reopened: plan_start opens a new one. Abandoning at R7 with plan_answer is the other way a session ends abandoned; it records the route, and this records none.`;

const PLAN_STATUS_DESCRIPTION =
  "Read one of your planning sessions: its sequence and status, every answer with its time, status and why it was reopened, what is still needed, the route the answers point to, the current question with what the hub shows with it, the card routing made or the plan row the session writes, and the card it waits on, if any, and, for a card blocked on your lead, how the hub woke the lead (a running session, a resumed session, a new session, or none: the card then waits for the lead's next run). A committed plan's cards are not listed here: the reply of the call that committed the plan lists them, and read_board shows them after. With planSessionId it also writes what is due: if the session waited on a card (a proposed intent the owner answers, overlap calls or proposed stop rules your lead or the owner confirms) and the answer has come, it is taken in first (approved: the answer stands and the card is closed done; rejected: that answer and those built on it reopen with the note, and the card is closed, done after the owner's rejection and cancelled after a lead's; moved on without a decision, or by someone who cannot confirm: they reopen and the card is left where it was put), and a sequence whose questions are all answered is finished, which can end routing at a card it creates, move the session to the rapid questions, abandon it at R7, or commit a rapid plan with its cards (the checks across answers run again first, and a commit held on a finishFirst plan is retried). Leave planSessionId out to list your open and waiting sessions, newest first, up to 20, which changes nothing.";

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
    .describe('The answer, a JSON object in the shape the question shows'),
};

const statusInput = {
  planSessionId: id
    .optional()
    .describe(`${SESSION}. Leave it out to list your open and waiting sessions`),
};

const SEQUENCE_NAMES: Record<PlanSessionView['sequence'], string> = {
  routing: 'routing',
  rapid: 'rapid operational',
};

const WAIT_TEXT = {
  intent: 'proposed intent',
  overlap: 'overlap calls',
  command: 'proposed stop rules',
} as const;

// The question a wait is on, and what to do once its answer says no.
const WAIT_KEY = { intent: 'R3', overlap: 'O1', command: 'O12' } as const;
// How the hub woke the lead for a card it filed (rapid.ts wakeLeads).
const WAKE_TEXT = {
  running: 'A session of your lead is running and was woken.',
  resumed:
    'Your lead had no session running, so the hub woke its latest work session in this project, which resumes it (a paused one is sent the message when it is resumed).',
  started:
    'Your lead had no session in this project, so the hub started one for it, opened with a message naming the card.',
  none: "The hub could not wake your lead (no session was running and starting one failed), so the card waits for your lead's next run.",
} as const;

const awaitingText = (
  outcome: Extract<PlanOutcome, { kind: 'awaiting' }>,
  session: PlanSessionView,
): string =>
  `Your ${WAIT_TEXT[outcome.on]} ${outcome.on === 'intent' ? 'is' : 'are'} on card #${outcome.taskId}, blocked on ${outcome.by === 'lead' ? 'your lead' : 'the owner'}.${outcome.wake === null ? '' : ` ${WAKE_TEXT[outcome.wake]}`} The session waits: you are woken when the card is answered; then call plan_status with planSessionId ${session.id}.`;

const decidedText = (
  outcome: Extract<PlanOutcome, { kind: 'decided' }>,
  holdsAbandon: boolean,
): string => {
  const who = outcome.by === 'lead' ? 'Your lead' : 'The owner';
  const key = WAIT_KEY[outcome.on];
  return outcome.approved
    ? `${who} approved the ${WAIT_TEXT[outcome.on]}; ${key} stands.`
    : `${who} did not approve the ${WAIT_TEXT[outcome.on]}${outcome.note === null ? '.' : `: ${endSentence(outcome.note)}`} ${waitRedo(outcome.on, holdsAbandon)}`;
};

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
      return `Plan #${outcome.planId} is committed and queued, with cards ${outcome.taskIds.map((taskId) => `#${taskId}`).join(', ')}: cards with no dependency are queued, and the hub queues each of the rest once every card it waits on reaches the dependency gate.${outcome.unassigned.length === 0 ? '' : ` Cards ${outcome.unassigned.map((taskId) => `#${taskId}`).join(', ')} name you as owner and are unassigned, since only a lead assigns a card and only to an agent it leads: nobody can start them until the owner or your lead assigns each to an agent.`} This session is committed.`;
    default:
      return '';
  }
};

const shownText = (shown: PlanShown | null): Array<string> => {
  if (shown === null) return [];
  if (shown.kind === 'unavailable') return [`Cannot show what this question needs: ${shown.why}`];
  if (shown.kind === 'overlap') {
    return shown.flags.length === 0
      ? ['Similar open plans: none flagged; answer {"calls": []}.']
      : [
          'Similar open plans, each needing a call:',
          ...shown.flags.map(
            (flag) => `- planId ${flag.planId} "${flag.title}" (shares: ${flag.shared.join(', ')})`,
          ),
        ];
  }
  return shown.entries.length === 0
    ? ['Parked ledger entries for these areas: none; answer {"marks": []}.']
    : [
        'Parked ledger entries for these areas, each needing a mark:',
        ...shown.entries.map((entry) => `- ${entry}`),
      ];
};

const sessionText = (session: PlanSessionView): Array<string> => [
  `Plan session ${session.id}: ${SEQUENCE_NAMES[session.sequence]} questions, ${session.status}, version ${session.version}.${session.routedTo === null ? '' : ` Routed to ${session.routedTo}.`}${session.taskId === null ? '' : ` Card #${session.taskId}.`}${session.planId === null ? '' : ` Plan #${session.planId}.`}`,
  ...(session.awaiting === null
    ? []
    : [
        `It waits on ${session.awaiting.by === 'lead' ? "your lead's" : "the owner's"} answer to card #${session.awaiting.taskId}, the ${WAIT_TEXT[session.awaiting.on]}; you are woken when it comes.${session.awaiting.wake === null ? '' : ` ${WAKE_TEXT[session.awaiting.wake]}`}`,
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

export const planStartTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<Record<string, never>>> =>
  tool('plan_start', planStartDescription(holdsAbandon), {}, async () => {
    try {
      return stepText(await ops.planStart(), holdsAbandon);
    } catch (error) {
      return failure('Start refused', error);
    }
  });

export const planAnswerTool = (
  ops: HubOps,
  holdsAbandon: boolean,
): ReturnType<typeof tool<typeof answerInput>> =>
  tool('plan_answer', planAnswerDescription(holdsAbandon), answerInput, async (input) => {
    try {
      return stepText(await ops.planAnswer(input), holdsAbandon);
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
