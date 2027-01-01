import { Op } from 'sequelize';
import {
  answerable,
  answeredOf,
  currentQuestion,
  deferrable,
  isFinished,
  openQuestions,
  reopenedBy,
  reopenedByAnswer,
} from '../../../shared/planning/engine';
import { routeOf } from '../../../shared/planning/route';
import { storedProbe } from '../../../shared/planning/brainstorm';
import { questionOf, questions } from '../../../shared/planning/sequences';
import type { Question, SequenceName } from '../../../shared/planning/sequences';
import type { TaskStatus, TaskTodoView } from '../../../shared/validation/Board';
import type {
  PlanDrawnOn,
  PlanOutcome,
  PlanSessionView,
  PlanStep,
} from '../../../shared/validation/PlanSession';
import type BoardPlan from '../../database/models/BoardPlan';
import PlanAnswer from '../../database/models/PlanAnswer';
import type { PlanAnswerAttributes } from '../../database/models/PlanAnswer';
import PlanSession from '../../database/models/PlanSession';
import type { PlanSessionAttributes } from '../../database/models/PlanSession';
import { closeFiled } from '../board/moves';
import { publishPlan, publishPlans, tellFinished } from '../board/plans';
import { publishTodos } from '../board/todos';
import { inBoardTransaction } from '../board/write';
import type { Write } from '../board/write';
import { cancelSessionPlan } from './abandon';
import { openLine } from './parent';
import { checkAnswer } from './checks';
import { finishers } from './finish';
import type { PlanCaller } from './finish';
import { statesOf, WAIT_NAMES, waitOn } from './lookups';
import { takeIn } from './checkpoints';
import type { Waiting } from './checkpoints';
import { ownerReply } from './owner';
import type { OwnerReply } from './owner';
import { recordAnswer } from './record';
import { contextOf, withShown } from './shown';

/*
 * Guided planning sessions: the rows behind plan_start, plan_answer, plan_defer, plan_revisit and
 * plan_status (claude/tools/planning.ts), driven by the pure state machine in
 * shared/planning/engine.ts over the questions in shared/planning/sequences.ts.
 *
 * A session belongs to its user and is continued only by runs of the agent that started it; any
 * other caller gets "not found", as for a session that does not exist. Every write is one board
 * transaction (board/write.ts inBoardTransaction, so the cards a session files are published and
 * their watchers woken like any card) that locks the session row, takes in the owner's answer to a
 * waiting intent first (settle), makes its change, finishes the sequence when nothing it needs is
 * open (finish.ts), and bumps `version`. A refusal changes nothing and comes back with the session
 * as it stands. An answer's checks read the owner's messages and the workspace before the
 * transaction opens, so no lock is held across them; if the session changed meanwhile the answer is
 * refused and asked again.
 *
 * The answer to a question keeps its time: answeredAt when it was first answered or deferred,
 * revisedAt whenever it changed since (re-answered, deferred, reopened, or a proposed intent
 * approved).
 *
 * Waits: every question the owner answers goes out through the one seam, owner.ts askOwner, which
 * files a card blocked on the owner and, in plan_answer, also asks the owner in the session's own
 * chat first (the call waits on it, then reads the session again: afterChat). The cards: R3's
 * proposal ("Approve intent: <text>"), S1's ("Approve mission: <text>"), S2's proposed spend cap,
 * R5's hard-to-undo items, an E4 round past its cap; a brainstorm probe or bank question sent as a
 * proposal, an ask or an opinion; and the checkpoints: O4's intent read-back, O7's unknowns and
 * spikes, O8's approach pick, and the whole draft (O14, S8, E8) before anything commits
 * (checkpoints.ts writes each card). The session waits (status awaiting) on that card, whose id the
 * answer stores. An answer on the card wakes the agent's run (sessions/boardWake.ts); one given in
 * the chat comes back as the result of the call that asked; the next call of any planning tool on
 * the session reads the answer (owner.ts ownerReply) and takes it in (checkpoints.ts takeIn): the
 * answer stands, or a question reopens, with the answers built on it, with the owner's words. A
 * decided card (approved, or a note) is closed as done; one moved on without a decision is left
 * where it was put. What the owner answers is the stored answer, which the card shows in its
 * blocked reason, written by the hub. O1's overlap calls need no approval: they stand as the
 * planner's.
 *
 * Questions wait for what they are built on (shared/planning/engine.ts): an answer is refused while
 * a question it depends on does not stand, and an answer reopens the answers built on it. A finisher
 * that finds the answers no longer agree (the rapid commit's checks) reopens the one that does not
 * fit, with why, instead of committing.
 *
 * plan_status (readSession) is a write too: it takes in a decided wait, and finishes a sequence
 * whose questions are all answered, which retries a rapid commit held on a finishFirst plan.
 */

import { PlanningError } from './errors';

export { PlanningError };

const ORDER = new Map(questions.map((question, index) => [question.key, index]));

const loadRows = async (write: Write, session: PlanSession): Promise<Array<PlanAnswer>> =>
  PlanAnswer.findAll({
    where: { planSessionId: session.id, userId: write.userId },
    transaction: write.transaction,
  });

// The answer the session waits on: one that stands, filed a card, and whose card's answer has not
// been taken in (approved, or settled by the owner's words).
const waitOf = (rows: ReadonlyArray<PlanAnswer>): Waiting | null => {
  for (const row of rows) {
    const on = waitOn(row.questionKey);
    const stored = row.answer as
      { taskId?: number; approved?: boolean; settled?: boolean } | null | undefined;
    if (
      on !== null &&
      row.status === 'answered' &&
      stored?.taskId !== undefined &&
      stored.approved !== true &&
      stored.settled !== true
    ) {
      return {
        key: row.questionKey,
        on,
        taskId: stored.taskId,
        stored,
      };
    }
  }
  return null;
};

// What an awaiting session waits on, for its view.
const awaitingOf = (
  session: PlanSession,
  rows: ReadonlyArray<PlanAnswer>,
): PlanSessionView['awaiting'] => {
  const wait = session.status === 'awaiting' ? waitOf(rows) : null;
  return wait === null ? null : { taskId: wait.taskId, on: wait.on, key: wait.key };
};

// The brainstorm answers a question draws on (sequences.ts drawsOn), as they stand.
const drawnOn = (question: Question, rows: ReadonlyArray<PlanAnswer>): Array<PlanDrawnOn> =>
  (question.drawsOn ?? []).flatMap((key) => {
    const row = rows.find((candidate) => candidate.questionKey === key);
    const stored = row?.status === 'answered' ? storedProbe(row.answer) : null;
    if (stored?.form === undefined || stored.words === undefined) return [];
    return [
      {
        key,
        title: questionOf(key)?.title ?? key,
        form: stored.form,
        words: stored.words,
        challenge: stored.challenge ?? null,
      },
    ];
  });

export const viewOf = (session: PlanSession, rows: ReadonlyArray<PlanAnswer>): PlanSessionView => {
  const states = statesOf(rows);
  const live = session.status === 'open';
  const current = live ? currentQuestion(session.sequence, states) : null;
  return {
    id: session.id,
    agentId: session.agentId,
    sessionId: session.sessionId,
    planId: session.planId,
    taskId: session.taskId,
    sequence: session.sequence,
    status: session.status,
    routedTo: session.routedTo,
    route: routeOf(answeredOf(states))?.route ?? null,
    parentPlanId: session.parentPlanId,
    lineKey: session.lineKey,
    awaiting: awaitingOf(session, rows),
    answers: rows
      .toSorted(
        (a, b) => (ORDER.get(a.questionKey) ?? Infinity) - (ORDER.get(b.questionKey) ?? Infinity),
      )
      .map((row) => ({
        questionKey: row.questionKey,
        status: row.status,
        answer: row.answer,
        note: row.note,
        answeredAt: row.answeredAt.toISOString(),
        revisedAt: row.revisedAt?.toISOString() ?? null,
      })),
    current:
      current === null
        ? null
        : {
            key: current.key,
            title: current.title,
            ask: current.ask,
            shape: current.shape,
            shown: null,
            drawsOn: drawnOn(current, rows),
          },
    open: live ? openQuestions(session.sequence, states).map((question) => question.key) : [],
    version: session.version,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  };
};

// Writes one answer row: created with its first time, or changed with its revision time.
const putAnswer = async (
  write: Write,
  { session, rows, key }: { session: PlanSession; rows: ReadonlyArray<PlanAnswer>; key: string },
  values: Pick<PlanAnswerAttributes, 'status' | 'answer' | 'note'>,
): Promise<void> => {
  const now = new Date();
  const existing = rows.find((row) => row.questionKey === key);
  if (existing === undefined) {
    await PlanAnswer.create(
      {
        planSessionId: session.id,
        userId: write.userId,
        questionKey: key,
        ...values,
        answeredAt: now,
      },
      { transaction: write.transaction },
    );
    return;
  }
  await existing.update({ ...values, revisedAt: now }, { transaction: write.transaction });
};

interface Pass {
  write: Write;
  caller: PlanCaller;
  session: PlanSession;
  outcomes: Array<PlanOutcome>;
  afterWrite: Array<() => Promise<void>>;
  heard: Array<{ taskId: number; inChat: boolean }>;
  todos: Array<TaskTodoView>;
  plans: Array<BoardPlan>;
  // plans a write ended, with the status each had, told to their watchers once it has committed
  ended: Array<{ plan: BoardPlan; from: TaskStatus }>;
}

const bump = async (pass: Pass, values: Partial<PlanSessionAttributes> = {}): Promise<void> => {
  await pass.session.update(
    { ...values, version: pass.session.version + 1 },
    { transaction: pass.write.transaction },
  );
};

// Finishes the session's sequence while nothing it needs is open; a finisher that moves the session
// to the next sequence has that one checked too. A finisher that refuses an answer reopens it, and
// those built on it, with why.
const advance = async (pass: Pass): Promise<void> => {
  for (;;) {
    const { session } = pass;
    if (session.status !== 'open') return;
    const rows = await loadRows(pass.write, session);
    const sequence: SequenceName = session.sequence;
    if (!isFinished(sequence, statesOf(rows))) return;
    const before = session.sequence;
    await finishers[sequence]({
      ...pass,
      rows,
      bump: async (values) => bump(pass, values),
      reopen: async (key, why) => {
        const keys = reopenedBy(sequence, statesOf(rows), key);
        await reopen(pass, rows, Array.isArray(keys) ? keys : [key], (reopened) =>
          reopened === key ? why : `Reopened because ${key} was reopened`,
        );
        await bump(pass);
      },
    });
    if (session.sequence === before) return;
  }
};

const reopen = async (
  pass: Pass,
  rows: ReadonlyArray<PlanAnswer>,
  keys: ReadonlyArray<string>,
  why: (key: string) => string,
): Promise<void> => {
  for (const key of keys) {
    const row = rows.find((candidate) => candidate.questionKey === key);
    await putAnswer(
      pass.write,
      { session: pass.session, rows, key },
      {
        status: 'reopened',
        answer: row?.answer ?? null,
        note: why(key),
      },
    );
  }
};

const closedAs = (status: TaskStatus | null): 'done' | 'cancelled' | null =>
  status === 'done' || status === 'cancelled' ? status : null;

// The owner's words that came with their answer: a note, or their reason for moving the card on.
const noteOf = (reply: Exclude<OwnerReply, { state: 'waiting' }>): string | null => {
  if (reply.state === 'replied') return reply.words;
  return reply.state === 'withdrawn' ? reply.note : null;
};

// Takes in the answer to the card the session waits on, when one has come (checkpoints.ts takeIn).
const settle = async (pass: Pass): Promise<void> => {
  const { write, session } = pass;
  const rows = await loadRows(write, session);
  const wait = waitOf(rows);
  if (wait === null) {
    // nothing to wait on (the answer row went missing): the session goes on
    await bump(pass, { status: 'open' });
    return;
  }
  const reply = await ownerReply(write, wait.taskId);
  if (reply.state === 'waiting') return;
  const states = statesOf(rows);
  const taken = takeIn(wait, reply, (key) => {
    const named = questionOf(key);
    return named?.sequence === session.sequence && states[key]?.status === 'answered';
  });
  if (taken.why === null) {
    await putAnswer(
      write,
      { session, rows, key: taken.key },
      {
        status: 'answered',
        answer: taken.answer,
        note: null,
      },
    );
  } else {
    const keys = reopenedBy(session.sequence, states, taken.key);
    await reopen(pass, rows, Array.isArray(keys) ? keys : [taken.key], (key) =>
      key === taken.key ? (taken.why ?? '') : `Reopened because ${taken.key} was reopened`,
    );
    if (taken.answer !== null) {
      await putAnswer(
        write,
        { session, rows, key: taken.key },
        {
          status: 'reopened',
          answer: taken.answer,
          note: taken.why,
        },
      );
    }
    if (taken.key !== wait.key && !(Array.isArray(keys) && keys.includes(wait.key))) {
      // the draft's note reopened a question the review is not built on: the review reopens too
      await reopen(pass, rows, [wait.key], () => `Reopened because ${taken.key} was reopened`);
    }
  }
  let closed: TaskStatus | null = null;
  if (reply.state !== 'withdrawn') {
    // the owner's answer to the card, approval or note, ends it done
    closed = await closeFiled(
      write,
      wait.taskId,
      taken.why === null
        ? `Answered; planning session ${session.id} goes on`
        : `Answered; planning session ${session.id} reopened ${taken.key}`,
      'done',
    );
  }
  await bump(pass, { status: 'open' });
  pass.outcomes.push({
    kind: 'decided',
    via: 'card',
    on: wait.on,
    waited: wait.key,
    key: taken.key,
    result: taken.result,
    approved: reply.state === 'approved',
    note: noteOf(reply),
    taskId: wait.taskId,
    closedAs: closedAs(closed),
  });
  if (taken.why === null) await advance(pass);
};

// Why a session that is not open takes no change, or null when it is open.
const closedText = (session: PlanSession, rows: ReadonlyArray<PlanAnswer>): string | null => {
  if (session.status === 'committed') {
    return `Plan session ${session.id} is committed; plan_start opens a new one`;
  }
  if (session.status === 'abandoned') {
    return `Plan session ${session.id} was abandoned; plan_start opens a new one`;
  }
  if (session.status === 'awaiting') {
    const wait = waitOf(rows);
    const what = wait === null ? 'the proposed intent' : `the ${WAIT_NAMES[wait.on]} (${wait.key})`;
    return `Plan session ${session.id} waits on the owner's answer to card #${wait?.taskId ?? '?'}, ${what}. You are woken with the answer; then call plan_status to go on`;
  }
  return null;
};

const findOwn = async (caller: PlanCaller, id: number, write?: Write): Promise<PlanSession> => {
  const session = await PlanSession.findOne({
    where: { id, userId: caller.userId, agentId: caller.agentId },
    ...(write === undefined
      ? {}
      : { transaction: write.transaction, lock: write.transaction.LOCK.UPDATE }),
  });
  if (session === null) throw new PlanningError(`Plan session ${id} not found`);
  return session;
};

// One write on the locked session: settle, then `work`, which answers a refusal or null.
const inSession = async (
  caller: PlanCaller,
  id: number,
  work: (pass: Pass, rows: Array<PlanAnswer>) => Promise<string | null>,
): Promise<PlanStep> => {
  const todos: Array<TaskTodoView> = [];
  const plans: Array<BoardPlan> = [];
  const ended: Array<{ plan: BoardPlan; from: TaskStatus }> = [];
  const afterWrite: Array<() => Promise<void>> = [];
  const heard: Array<{ taskId: number; inChat: boolean }> = [];
  const step = await inBoardTransaction(caller.userId, async (write) => {
    const session = await findOwn(caller, id, write);
    const pass: Pass = {
      write,
      caller,
      session,
      outcomes: [],
      afterWrite,
      heard,
      todos,
      plans,
      ended,
    };
    if (session.status === 'awaiting') await settle(pass);
    const refused = await work(pass, await loadRows(write, session));
    return {
      session: viewOf(session, await loadRows(write, session)),
      refused,
      outcomes: pass.outcomes,
    };
  });
  publishTodos(caller.userId, todos);
  await publishPlans(caller.userId, plans);
  for (const { plan, from } of ended) {
    await publishPlan(caller.userId, plan);
    tellFinished(caller.userId, plan, from, `agent #${caller.agentId}, abandoning planning`);
  }
  // after the write commits; the board's own wake of its watchers is not awaited, so a session
  // started here usually, not provably, comes after it and is not also woken by the move that filed
  // its card; each step answers its own failure
  for (const next of afterWrite) await next();
  return heard.length === 0 ? withShown(caller, step) : afterChat(caller, id, step, heard);
};

/*
 * The step of a call that put a card's question to the owner's chat (owner.ts), once the chat
 * ended: the session is read again, which takes in an answer the owner gave in the chat (written on
 * the card) or on the board meanwhile, and the call answers with that. A card the read took an
 * answer on is no longer awaiting, so its line is dropped; the answers the owner gave in chat say so.
 */
const afterChat = async (
  caller: PlanCaller,
  id: number,
  first: PlanStep,
  heard: ReadonlyArray<{ taskId: number; inChat: boolean }>,
): Promise<PlanStep> => {
  const again = await inSession({ ...caller, chat: undefined }, id, async (pass) => {
    await advance(pass);
    return null;
  });
  const decided = new Set(
    again.outcomes.flatMap((outcome) => (outcome.kind === 'decided' ? [outcome.taskId] : [])),
  );
  const inChat = new Set(heard.filter((entry) => entry.inChat).map((entry) => entry.taskId));
  return {
    session: again.session,
    refused: first.refused ?? again.refused,
    outcomes: [
      ...first.outcomes.filter(
        (outcome) => !(outcome.kind === 'awaiting' && decided.has(outcome.taskId)),
      ),
      ...again.outcomes.map((outcome) =>
        outcome.kind === 'decided' && inChat.has(outcome.taskId)
          ? { ...outcome, via: 'chat' as const }
          : outcome,
      ),
    ],
  };
};

// The parent plan and line a session is opened on (plan_start), both or neither.
export interface StartLine {
  parentPlanId: number;
  lineKey: string;
}

/*
 * Opens a session: on the brainstorm, then routing, or on a strategic plan's line of effort, which
 * plans the line's child just in time (parent.ts openLine says when it may): an experiment line goes
 * straight to the experiment questions (the parent's owner answered the brainstorm when the parent
 * was planned), and a rapid line to the brainstorm and routing, which then always goes on to the
 * rapid questions (finish.ts).
 */
export const startSession = async (caller: PlanCaller, line?: StartLine): Promise<PlanStep> => {
  const parent =
    line === undefined ? null : await openLine(caller, line.parentPlanId, line.lineKey);
  const session = await PlanSession.create({
    userId: caller.userId,
    agentId: caller.agentId,
    sessionId: caller.sessionId,
    sequence: parent?.line.childType === 'experiment' ? 'experiment' : 'brainstorm',
    parentPlanId: parent?.plan.id ?? null,
    lineKey: parent?.line.key ?? null,
  });
  return withShown(caller, { session: viewOf(session, []), refused: null, outcomes: [] });
};

// The session as it stands, with any owner's answer it waited on taken in.
export const readSession = async (caller: PlanCaller, id: number): Promise<PlanStep> =>
  inSession(caller, id, async (pass) => {
    await advance(pass);
    return null;
  });

// Ends a session that is open or waiting, at any question, with the agent's reason: the card it
// waits on is cancelled, and the plan row it created is cancelled when
// it has not been started and no card but the session's own is on it (abandon.ts). A decision already
// made on the card is taken in first (inSession), so an answer that has come is not lost, and the
// card it closed is the one the reply names.
export const abandonSession = async (
  caller: PlanCaller,
  id: number,
  reason: string,
): Promise<PlanStep> =>
  inSession(caller, id, async (pass, rows) => {
    const { session } = pass;
    if (session.status === 'committed' || session.status === 'abandoned') {
      return `Plan session ${session.id} is ${session.status}; there is nothing to abandon`;
    }
    const taken = pass.outcomes.findLast((outcome) => outcome.kind === 'decided');
    // an answer taken in first: the card it came on is closed, or left open where it was put
    let card: Extract<PlanOutcome, { kind: 'abandoned' }>['card'] =
      taken?.kind === 'decided' ? { taskId: taken.taskId, status: taken.closedAs ?? 'open' } : null;
    const wait = session.status === 'awaiting' ? waitOf(rows) : null;
    if (wait !== null) {
      const status = closedAs(
        await closeFiled(
          pass.write,
          wait.taskId,
          `Abandoned; planning session ${session.id} ended: ${reason}`,
          'cancelled',
        ),
      );
      card = { taskId: wait.taskId, status: status ?? 'gone' };
    }
    const cancelled = await cancelSessionPlan(pass.write, session);
    if (cancelled !== null) {
      pass.ended.push({ plan: cancelled.plan, from: cancelled.from });
      // a withdrawn card, left where someone put it, goes with the plan
      if (taken?.kind === 'decided' && cancelled.cards.includes(taken.taskId)) {
        card = { taskId: taken.taskId, status: 'cancelled' };
      }
    }
    await bump(pass, { status: 'abandoned' });
    pass.outcomes.push({
      kind: 'abandoned',
      reason,
      planCancelled: cancelled?.plan.id ?? null,
      card,
    });
    return null;
  });

// The agent's open and waiting sessions, newest first.
export const listSessions = async (caller: PlanCaller): Promise<Array<PlanSessionView>> => {
  const sessions = await PlanSession.findAll({
    where: {
      userId: caller.userId,
      agentId: caller.agentId,
      status: { [Op.in]: ['open', 'awaiting'] },
    },
    order: [['id', 'DESC']],
    limit: 20,
  });
  if (sessions.length === 0) return [];
  const rows = await PlanAnswer.findAll({
    where: { userId: caller.userId, planSessionId: { [Op.in]: sessions.map(({ id }) => id) } },
  });
  return sessions.map((session) =>
    viewOf(
      session,
      rows.filter((row) => row.planSessionId === session.id),
    ),
  );
};

export const answerQuestion = async (
  caller: PlanCaller,
  id: number,
  key: string,
  raw: unknown,
): Promise<PlanStep> => {
  const before = await readSession(caller, id);
  const refuse = (refused: string): PlanStep => ({ ...before, refused });
  if (before.session.status !== 'open') {
    return inSession(caller, id, async (pass, rows) =>
      Promise.resolve(
        closedText(pass.session, rows) ??
          'The session reopened while your answer was on its way; nothing was saved. Read the question below and answer again',
      ),
    );
  }
  const states = Object.fromEntries(
    before.session.answers.map((row) => [
      row.questionKey,
      { status: row.status, answer: row.answer },
    ]),
  );
  const question = answerable(before.session.sequence, states, key);
  if ('refused' in question) return refuse(question.refused);
  const checked = await checkAnswer(contextOf(caller, before.session), question, raw);
  if ('refused' in checked) return refuse(`${key} refused: ${checked.refused}`);
  return inSession(caller, id, async (pass, rows) => {
    const closed = closedText(pass.session, rows);
    if (closed !== null) return closed;
    if (pass.session.version !== before.session.version) {
      return 'The session changed while your answer was being checked; nothing was saved. Read plan_status and answer again';
    }
    const answer = await recordAnswer(
      { ...pass, rows, bump: async (values) => bump(pass, values) },
      key,
      checked.answer,
    );
    await putAnswer(
      pass.write,
      { session: pass.session, rows, key },
      { status: 'answered', answer, note: null },
    );
    await reopen(
      pass,
      rows,
      reopenedByAnswer(pass.session.sequence, statesOf(rows), key),
      () => `Reopened because ${key}, which it is built on, was answered`,
    );
    if (pass.session.status === 'open') await bump(pass);
    await advance(pass);
    return null;
  });
};

export const deferQuestion = async (
  caller: PlanCaller,
  id: number,
  key: string,
): Promise<PlanStep> =>
  inSession(caller, id, async (pass, rows) => {
    const closed = closedText(pass.session, rows);
    if (closed !== null) return closed;
    const question = deferrable(pass.session.sequence, statesOf(rows), key);
    if ('refused' in question) return question.refused;
    const row = rows.find((candidate) => candidate.questionKey === key);
    await putAnswer(
      pass.write,
      { session: pass.session, rows, key },
      {
        status: 'deferred',
        answer: row?.answer ?? null,
        note: null,
      },
    );
    await bump(pass);
    return null;
  });

export const revisitQuestion = async (
  caller: PlanCaller,
  id: number,
  key: string,
): Promise<PlanStep> =>
  inSession(caller, id, async (pass, rows) => {
    const closed = closedText(pass.session, rows);
    if (closed !== null) return closed;
    const keys = reopenedBy(pass.session.sequence, statesOf(rows), key);
    if (!Array.isArray(keys)) return keys.refused;
    await reopen(pass, rows, keys, (reopened) =>
      reopened === key ? 'Revisited' : `Reopened because ${key} was revisited`,
    );
    await bump(pass);
    return null;
  });
