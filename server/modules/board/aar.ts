import { Op, QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import BoardPlan from '../../database/models/BoardPlan';
import PlanSession from '../../database/models/PlanSession';
import Task from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import TaskVerification from '../../database/models/TaskVerification';
import {
  CleanAnswersSchema,
  TroubledAnswersSchema,
  AAR_QUOTE_MIN,
} from '../../../shared/validation/Aar';
import type { AarKind, StoredAar } from '../../../shared/validation/Aar';
import type { TaskStatus } from '../../../shared/validation/Board';
import { delegateReach } from '../org/reach';
import { itemLines } from './aarItems';
import { BoardError } from './errors';
import { publishPlan } from './plans';
import { spikeOf, TIME_BOX_HIT_NOTE } from './spike';
import { ESCALATED_NOTE } from './verify';
import { escapePromptText, neutralizePromptTags } from '../notes/promptText';
import { cutAfter } from '../clipText';
import { findOwned } from '../findOwned';

/*
 * A plan's after action review (AAR), to learn why some plans execute better than others.
 *
 * The pack (compilePack): the plan's records as plain text, one labelled line per record, the label
 * in square brackets first: [plan intent], [plan measure 1], and per card [card #12 title],
 * [card #12 exit test], [card #12 spike], [card #12 claim 2], [card #12 verifier 1],
 * [card #12 event 3], [card #12 time]. Labels are unique and stable (events and claims are numbered in
 * the order they were written, and only ever appended). A line's text may run over several lines (an
 * intent word for word); the label is on its first.
 *
 * Clean or troubled (kindOf): troubled when any card had a verifier fail, an escalation, a block or a
 * spike's time box run out, found from the records (taskVerifications, and the history lines of
 * tasks: any move into blocked, a note starting ESCALATED_NOTE or TIME_BOX_HIT_NOTE); clean
 * otherwise. A troubled plan gets the four Army questions, a clean one the single question of what
 * went right and why. Both say why the review exists.
 *
 * The leader (leaderOf) is the guided planning session that made the plan (planSessions.planId, its
 * latest with an agent and a session). The hub wakes that session once (startAar), when the plan's
 * last card is done or cancelled; boardPlans.aarStartedAt is the once, claimed by one conditional
 * update, so two cards closing together wake it once, and the claim publishes the plan's row so the
 * owner's open clients read the review as started. A wake that could not be sent is logged and
 * not retried: the leader (or a lead of it) reads the pack any time with readAarPack. A plan whose
 * cards no planning session filed has no leader here: nothing wakes, and nobody but the owner reads.
 *
 * The answer (submitAar) carries, for every cause and every reason it went right, a quote copied
 * from the pack and the label of the line it came from. The pack is compiled again at submit, and a
 * quote it does not hold under that label is refused, naming which one, so no cause is invented. The
 * accepted answer is stored on the plan (boardPlans.aar), once.
 */

export interface PackEntry {
  label: string;
  text: string;
}

export interface Troubles {
  verifierFails: number;
  escalations: number;
  blocks: number;
  timeBoxHits: number;
}

export interface Pack {
  planId: number;
  title: string;
  kind: AarKind;
  troubles: Troubles;
  // every card of the plan is done or cancelled, and there is at least one
  finished: boolean;
  entries: ReadonlyArray<PackEntry>;
  text: string;
}

const CLOSED: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];

const bracket = (label: string): string => `[${label}]`;

const duration = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 120) return `${minutes} min`;
  const hours = minutes / 60;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} days`;
};

// How long a card spent in each status, from its history lines, up to its last line.
const timeLine = (events: ReadonlyArray<TaskEvent>, status: TaskStatus): string | null => {
  const [first] = events;
  const last = events.at(-1);
  if (first === undefined || last === undefined) return null;
  const spent = new Map<TaskStatus, number>();
  for (const [index, event] of events.entries()) {
    const next = events[index + 1];
    if (next === undefined) break;
    spent.set(
      event.toStatus,
      (spent.get(event.toStatus) ?? 0) + (Number(next.at) - Number(event.at)),
    );
  }
  const parts = [...spent].map(([name, ms]) => `${name} ${duration(ms)}`);
  const total = duration(Number(last.at) - Number(first.at));
  return `${CLOSED.includes(status) ? `${status} after ${total}` : `still ${status} after ${total}`}; time in each status: ${parts.length === 0 ? 'none yet' : parts.join(', ')}`;
};

const actorText = (event: TaskEvent, names: Map<number, string>): string => {
  if (event.actorKind === 'owner') return 'the owner';
  if (event.actorKind === 'hub') return 'the hub';
  const id = event.actorAgentId;
  return id === null ? 'a deleted agent' : `agent ${names.get(id) ?? '(deleted)'} #${id}`;
};

const eventText = (event: TaskEvent, names: Map<number, string>): string =>
  `${event.at.toISOString()} ${event.fromStatus ?? 'new'} -> ${event.toStatus} by ${actorText(event, names)}${event.note === null || event.note === '' ? '' : `: ${event.note}`}`;

const startsWith = (event: TaskEvent, start: string): boolean =>
  event.note?.startsWith(start) === true;

interface Records {
  events: ReadonlyArray<TaskEvent>;
  verifications: ReadonlyArray<TaskVerification>;
  names: Map<number, string>;
}

// The cards' history lines and verifications, with the names of the agents they mention.
const recordsOf = async (userId: number, cards: ReadonlyArray<Task>): Promise<Records> => {
  const taskId = { [Op.in]: cards.map((card) => card.id) };
  const [events, verifications] =
    cards.length === 0
      ? [[], []]
      : await Promise.all([
          TaskEvent.findAll({ where: { userId, taskId }, order: [['id', 'ASC']] }),
          TaskVerification.findAll({ where: { userId, taskId }, order: [['id', 'ASC']] }),
        ]);
  const agentIds = [
    ...new Set([
      ...events.flatMap((event) => (event.actorAgentId === null ? [] : [event.actorAgentId])),
      ...verifications.map((row) => row.agentId),
    ]),
  ];
  const agents =
    agentIds.length === 0
      ? []
      : await Agent.findAll({
          attributes: ['id', 'name'],
          where: { userId, id: { [Op.in]: agentIds } },
        });
  return { events, verifications, names: new Map(agents.map((agent) => [agent.id, agent.name])) };
};

// The plan's own lines: intent word for word, mission, measures, and how its cards stand.
const planEntries = (plan: BoardPlan, cards: ReadonlyArray<Task>): Array<PackEntry> => {
  const intent = plan.paragraphs?.intent?.trim() ?? '';
  const mission = plan.paragraphs?.mission?.trim() ?? '';
  const counts = CLOSED.map(
    (status) => `${cards.filter((card) => card.status === status).length} ${status}`,
  );
  const open = cards.filter((card) => !CLOSED.includes(card.status)).length;
  return [
    { label: 'plan intent', text: intent === '' ? '(none recorded)' : intent },
    ...(mission === '' ? [] : [{ label: 'plan mission', text: mission }]),
    ...plan.measures.map((measure, index) => ({
      label: `plan measure ${index + 1}`,
      text: `${measure.kind}: ${measure.text}`,
    })),
    {
      label: 'plan status',
      text: `${plan.status}; ${cards.length} cards: ${counts.join(', ')}, ${open} still open`,
    },
  ];
};

const spikeText = (notes: string): string | null => {
  const spike = spikeOf(notes);
  if (spike === null) return null;
  const box = spike.timeBoxMinutes === null ? 'none recorded' : `${spike.timeBoxMinutes} minutes`;
  return `Predicted answer, written before it started: ${spike.predicted}. Time box: ${box}; fallback: ${spike.fallback ?? 'none recorded'}. Its findings are the claims below.`;
};

const verifierText = (row: TaskVerification, names: Map<number, string>): string =>
  `round ${row.round}, lens ${row.lens}, agent ${names.get(row.agentId) ?? '(deleted)'} #${row.agentId}: ${row.verdict ?? 'no verdict yet'}${row.findings.length === 0 ? '' : `. Findings: ${row.findings.join(' | ')}`}`;

// One card's lines, adding what it cost to `troubles`.
const cardEntries = (
  card: Task,
  { events, verifications, names }: Records,
  troubles: Troubles,
): Array<PackEntry> => {
  const own = events.filter((event) => event.taskId === card.id);
  const at = (what: string): string => `card #${card.id} ${what}`;
  const exitTest = card.exitTest?.trim() ?? '';
  const spike = spikeText(card.notes);
  const time = timeLine(own, card.status);
  const checks = verifications.filter((row) => row.taskId === card.id);
  troubles.verifierFails += checks.filter((row) => row.verdict === 'fail').length;
  troubles.blocks += own.filter(
    (event) => event.toStatus === 'blocked' && event.fromStatus !== 'blocked',
  ).length;
  troubles.escalations += own.filter((event) => startsWith(event, ESCALATED_NOTE)).length;
  troubles.timeBoxHits += own.filter((event) => startsWith(event, TIME_BOX_HIT_NOTE)).length;
  return [
    { label: at('title'), text: card.title },
    { label: at('exit test'), text: exitTest === '' ? '(none)' : (card.exitTest ?? '') },
    ...(spike === null ? [] : [{ label: at('spike'), text: spike }]),
    ...(card.claims ?? []).map((claim, index) => ({
      label: at(`claim ${index + 1}`),
      text: `${claim.criterion} -- ${claim.evidence}`,
    })),
    ...checks.map((row, index) => ({
      label: at(`verifier ${index + 1}`),
      text: verifierText(row, names),
    })),
    ...(card.failedVerifications > 0
      ? [
          {
            label: at('failed verifications'),
            text: `${card.failedVerifications} failed verification round${card.failedVerifications === 1 ? '' : 's'}`,
          },
        ]
      : []),
    ...own.map((event, index) => ({
      label: at(`event ${index + 1}`),
      text: eventText(event, names),
    })),
    ...(time === null ? [] : [{ label: at('time'), text: time }]),
  ];
};

// The plan's records as labelled entries and the troubles found in them.
const entriesOf = async (
  userId: number,
  plan: BoardPlan,
  cards: ReadonlyArray<Task>,
): Promise<{ entries: Array<PackEntry>; troubles: Troubles }> => {
  const records = await recordsOf(userId, cards);
  const troubles: Troubles = { verifierFails: 0, escalations: 0, blocks: 0, timeBoxHits: 0 };
  // Every record is another agent's words (titles, intent, claims, findings, names, notes), so the
  // hub's tags in it are made inert here, once, for the text sent and the text quotes are checked
  // against alike; tags only, so a quote of any other text still matches.
  const entries = [
    ...planEntries(plan, cards),
    ...cards.flatMap((card) => cardEntries(card, records, troubles)),
    {
      label: 'plan troubles',
      text: `verifier fails: ${troubles.verifierFails}; escalations: ${troubles.escalations}; blocks: ${troubles.blocks}; time-box hits: ${troubles.timeBoxHits}`,
    },
  ].map((entry) => ({ ...entry, text: neutralizePromptTags(entry.text) }));
  return { entries, troubles };
};

export const kindOf = (troubles: Troubles): AarKind =>
  troubles.verifierFails + troubles.escalations + troubles.blocks + troubles.timeBoxHits === 0
    ? 'clean'
    : 'troubled';

const findPlan = async (userId: number, planId: number): Promise<BoardPlan> => {
  const plan = await findOwned(
    BoardPlan,
    { id: planId, userId },
    () => new BoardError(`Plan ${planId} not found`, 'notFound'),
  );
  return plan;
};

export const compilePack = async (userId: number, planId: number): Promise<Pack> => {
  const plan = await findPlan(userId, planId);
  const cards = await Task.findAll({ where: { userId, planId }, order: [['id', 'ASC']] });
  const { entries, troubles } = await entriesOf(userId, plan, cards);
  const header = `After action review pack for plan #${plan.id} "${escapePromptText(plan.title)}". Each record below starts with its source label in square brackets; quote only text found under a label.`;
  return {
    planId,
    title: plan.title,
    kind: kindOf(troubles),
    troubles,
    finished: cards.length > 0 && cards.every((card) => CLOSED.includes(card.status)),
    entries,
    text: [header, ...entries.map((entry) => `${bracket(entry.label)} ${entry.text}`)].join('\n'),
  };
};

const PURPOSE =
  'Why this review exists: the owner wants to learn why some plans execute better than others.';

const troubledQuestions = (troubles: Troubles): string =>
  [
    `This plan had trouble (verifier fails ${troubles.verifierFails}, escalations ${troubles.escalations}, blocks ${troubles.blocks}, time-box hits ${troubles.timeBoxHits}), so answer the four after action review questions with submit_aar:`,
    '1. What was supposed to happen? (answers.supposed: from the intent, measures and exit tests above)',
    '2. What happened? (answers.happened: what the records show, with the time it took)',
    '3. Why was there a difference? (answers.causes: causes, not symptoms. Each one carries a quote copied exactly from the pack and the label of the line it came from)',
    '4. What should be sustained, and what improved? (answers.sustain: each item with a quote and its label; answers.improve: each item as text)',
    PURPOSE,
  ].join('\n');

const CLEAN_QUESTIONS = [
  'This plan was clean: no verifier fail, no escalation, no block and no time-box hit. Answer the one question with submit_aar:',
  'What went right, and why? (answers.wentRight: for each, what went right, why it did, and a quote copied exactly from the pack with the label of the line it came from)',
  PURPOSE,
].join('\n');

export const questionsOf = (pack: Pick<Pack, 'kind' | 'troubles'>): string =>
  pack.kind === 'clean' ? CLEAN_QUESTIONS : troubledQuestions(pack.troubles);

// The pack and its questions: what the wake-up and read_aar_pack hand the leader.
export const packWithQuestions = (pack: Pack): string => `${pack.text}\n\n${questionsOf(pack)}`;

/*
 * The plan's leader: the agent and session of the latest guided planning session that made the plan.
 * Null when no planning session did.
 */
export const leaderOf = async (
  userId: number,
  planId: number,
): Promise<{ agentId: number; sessionId: string } | null> => {
  const session = await PlanSession.findOne({
    where: { userId, planId, agentId: { [Op.ne]: null }, sessionId: { [Op.ne]: null } },
    order: [['id', 'DESC']],
  });
  if (session === null || session.agentId === null || session.sessionId === null) return null;
  return { agentId: Number(session.agentId), sessionId: session.sessionId };
};

/*
 * Starts the plan's review when its last card has closed. It does not finish the plan: the plan's
 * status follows its cards in the same write that closed the card (planStatus.ts), and the review
 * only wakes the leader. Claims the review (once, whatever number of cards close together) and
 * answers the leader's session with the pack and questions to send. Null when the plan still has an
 * open card or no cards, has no leader, was started before, or was rejected by the owner (a
 * rejected plan's cards were cancelled before any work, so there is nothing to review).
 */
export const startAar = async (
  userId: number,
  planId: number,
): Promise<{ sessionId: string; title: string; text: string } | null> => {
  const pack = await compilePack(userId, planId);
  if (!pack.finished) return null;
  const leader = await leaderOf(userId, planId);
  if (leader === null) return null;
  const claimed = await sequelize.query(
    `UPDATE "boardPlans" SET "aarStartedAt" = now()
      WHERE "id" = :planId AND "userId" = :userId AND "aarStartedAt" IS NULL
        AND "approval" IS DISTINCT FROM 'rejected'
      RETURNING "id"`,
    { replacements: { planId, userId }, type: QueryTypes.SELECT },
  );
  if (claimed.length === 0) return null;
  // the plan's row goes out as changed, so an open Lessons page reads the review as started; its
  // version stays, since nothing the owner edits moved
  await publishPlan(userId, await findPlan(userId, planId));
  return { sessionId: leader.sessionId, title: pack.title, text: packWithQuestions(pack) };
};

/*
 * How the agent stands to the user's plan: its leader, a lead of its leader (the agent's delegate
 * lines reach the leader), neither, or the plan has no leader. Another user's plan, or a missing
 * one, is "Plan <id> not found". The after action review and the agent plan edits (agentPlans.ts) share it.
 */
export const standingOn = async (
  userId: number,
  agentId: number,
  planId: number,
): Promise<'leader' | 'lead' | 'outside' | 'noLeader'> => {
  await findPlan(userId, planId);
  const leader = await leaderOf(userId, planId);
  if (leader === null) return 'noLeader';
  if (leader.agentId === agentId) return 'leader';
  return (await delegateReach(userId, agentId)).targets.some(
    (target) => target.agentId === leader.agentId,
  )
    ? 'lead'
    : 'outside';
};

// Refuses an agent that is neither the plan's leader nor a lead of it (its delegate lines reach it).
const assertMayReview = async (userId: number, agentId: number, planId: number): Promise<void> => {
  const standing = await standingOn(userId, agentId, planId);
  if (standing !== 'leader' && standing !== 'lead') {
    throw new BoardError(
      `Plan ${planId}'s after action review is for its leader, or a lead of its leader`,
      'invalid',
    );
  }
};

// read_aar_pack: the pack and the questions, with the stored review when one was submitted.
export const readAarPack = async (
  userId: number,
  agentId: number,
  planId: number,
): Promise<string> => {
  await assertMayReview(userId, agentId, planId);
  const [pack, plan] = await Promise.all([compilePack(userId, planId), findPlan(userId, planId)]);
  const open = pack.finished
    ? []
    : [
        `Plan ${planId} still has open cards, so this is the pack so far and it cannot be submitted yet.`,
      ];
  const stored =
    plan.aar === null
      ? []
      : [
          `This plan's review was submitted already:\n${JSON.stringify(plan.aar, null, 2)}`,
          `Items a lesson can answer (record_lesson aarItem, kind and number):\n${itemLines(plan.aar).join('\n')}`,
        ];
  return [...open, packWithQuestions(pack), ...stored].join('\n\n');
};

interface Grounded {
  where: string;
  quote: string;
  source: string;
}

const preview = (quote: string): string => cutAfter(quote, 60, '...');

// What is wrong with each quote: not in the pack, an unknown label, or not under that label.
export const quoteProblems = (pack: Pack, quotes: ReadonlyArray<Grounded>): Array<string> =>
  quotes.flatMap(({ where, quote, source }) => {
    const label = source.replace(/^\[|\]$/g, '').trim();
    const entry = pack.entries.find((candidate) => candidate.label === label);
    const shown = `${where} ("${preview(quote)}")`;
    if (!pack.text.includes(quote)) return [`${shown}: the quote is not in the pack`];
    if (entry === undefined) return [`${shown}: no line of the pack is labelled [${label}]`];
    if (!entry.text.includes(quote)) {
      return [`${shown}: the quote is in the pack but not under the line [${label}]`];
    }
    return [];
  });

const groundedOf = (kind: AarKind, answers: unknown): Array<Grounded> => {
  if (kind === 'clean') {
    const clean = v.parse(CleanAnswersSchema, answers);
    return clean.wentRight.map((item, index) => ({ where: `wentRight[${index}]`, ...item }));
  }
  const troubled = v.parse(TroubledAnswersSchema, answers);
  return [
    ...troubled.causes.map((item, index) => ({ where: `causes[${index}]`, ...item })),
    ...troubled.sustain.map((item, index) => ({ where: `sustain[${index}]`, ...item })),
  ];
};

/*
 * submit_aar: checks the answers against the kind the pack has now (clean or troubled), every quote
 * against the pack compiled again now, and stores them on the plan, once. The plan's cards must all
 * be closed. Answers the stored review.
 */
export const submitAar = async (
  userId: number,
  agentId: number,
  planId: number,
  answers: unknown,
): Promise<StoredAar> => {
  await assertMayReview(userId, agentId, planId);
  const pack = await compilePack(userId, planId);
  if (!pack.finished) {
    throw new BoardError(
      `Plan ${planId} still has open cards, so its review waits until the last one is done or cancelled`,
      'invalid',
    );
  }
  const parsed = v.parse(
    pack.kind === 'clean' ? CleanAnswersSchema : TroubledAnswersSchema,
    answers,
  );
  const problems = quoteProblems(pack, groundedOf(pack.kind, parsed));
  if (problems.length > 0) {
    throw new BoardError(
      `Review refused, quotes must be copied exactly from the pack (${AAR_QUOTE_MIN} characters at least) with the label of their line:\n${problems.join('\n')}`,
      'invalid',
    );
  }
  const stored: StoredAar = {
    kind: pack.kind,
    submittedAt: new Date().toISOString(),
    submittedByAgentId: agentId,
    answers: parsed,
  };
  const plan = await sequelize.transaction(async (transaction) => {
    const locked = await BoardPlan.findOne({
      where: { id: planId, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (locked === null) throw new BoardError(`Plan ${planId} not found`, 'notFound');
    if (locked.aar !== null) {
      throw new BoardError(`Plan ${planId} has its review already`, 'conflict');
    }
    await locked.update({ aar: stored, version: locked.version + 1 }, { transaction });
    return locked;
  });
  await publishPlan(userId, plan);
  return stored;
};
