import { Op } from 'sequelize';
import * as v from 'valibot';
import type { StoredIntent } from '../../../shared/planning/answers';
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
import { CommandAnswerSchema, OverlapAnswerSchema } from '../../../shared/planning/rapid';
import type { StoredCommand, StoredOverlap } from '../../../shared/planning/rapid';
import { questionOf, questions } from '../../../shared/planning/sequences';
import type { SequenceName } from '../../../shared/planning/sequences';
import type { TaskStatus, TaskTodoView } from '../../../shared/validation/Board';
import type {
  LeadWake,
  PlanOutcome,
  PlanSessionView,
  PlanShown,
  PlanStep,
  PlanWait,
} from '../../../shared/validation/PlanSession';
import type BoardPlan from '../../database/models/BoardPlan';
import PlanAnswer from '../../database/models/PlanAnswer';
import type { PlanAnswerAttributes } from '../../database/models/PlanAnswer';
import PlanSession from '../../database/models/PlanSession';
import type { PlanSessionAttributes } from '../../database/models/PlanSession';
import Session from '../../database/models/Session';
import { closeFiled, fileForOwner, leadDecision, ownerDecision } from '../board/moves';
import { publishPlan, tellFinished } from '../board/plans';
import { insertTask } from '../board/tasks';
import { publishTodos } from '../board/todos';
import { inBoardTransaction } from '../board/write';
import type { Write } from '../board/write';
import { cancelSessionPlan } from './abandon';
import { checkAnswer } from './checks';
import { answeredIn, finishers } from './finish';
import type { PlanCaller } from './finish';
import { statesOf, WAIT_NAMES, WAITS } from './lookups';
import { confirmedCommand, recordCommand, recordOverlap } from './rapid';
import { overlapFlags, parkedFor } from './reads';
import type { PlanContext } from './reads';
import { endLeadWatches } from './wake';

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
 * Waits: R3's proposal files a card "Approve intent: <text>" blocked on the owner (board/moves.ts
 * fileForOwner), and O1's calls, when anything was flagged, a card for the caller's lead to confirm
 * (rapid.ts recordOverlap: blocked on lead, or on the owner when no seat leads the caller). The
 * session waits (status awaiting) on that card, whose id the answer stores. The answer wakes the
 * agent's run (sessions/boardWake.ts: the owner's answer to the asker, a lead's move to the watching
 * session); the next call of any planning tool on the session reads it (ownerDecision,
 * leadDecision): approved, the answer stands and the card is closed as done; rejected, the answer
 * and those built on it reopen with the note and the card is closed too (done after the owner's
 * rejection, which is their answer; cancelled after a lead's, which is a move away from
 * inProgress); moved on without a decision, or by someone who cannot confirm, they reopen and the
 * card is left where it was put. What is approved or confirmed is the stored answer, which the card
 * shows in its blocked reason, written by the hub (rapid.ts callsText, fileIntent here).
 *
 * Questions wait for what they are built on (shared/planning/engine.ts): an answer is refused while
 * a question it depends on does not stand, and an answer reopens the answers built on it. A finisher
 * that finds the answers no longer agree (the rapid commit's checks) reopens the one that does not
 * fit, with why, instead of committing.
 *
 * plan_status (readSession) is a write too: it takes in a decided wait, and finishes a sequence
 * whose questions are all answered, which retries a rapid commit held on a finishFirst plan.
 */

export class PlanningError extends Error {
  override readonly name = 'PlanningError';
}

const ORDER = new Map(questions.map((question, index) => [question.key, index]));

const loadRows = async (write: Write, session: PlanSession): Promise<Array<PlanAnswer>> =>
  PlanAnswer.findAll({
    where: { planSessionId: session.id, userId: write.userId },
    transaction: write.transaction,
  });

interface Wait {
  key: string;
  on: PlanWait;
  taskId: number;
  by: 'lead' | 'patrick';
  wake: LeadWake | null;
  stored: StoredIntent | StoredOverlap | StoredCommand;
}

// An answer stored before the wake was recorded said only whether the card waited for the lead's
// next run (nextRun true) or a running session was woken (false).
const legacyWake = (nextRun: boolean | undefined): LeadWake =>
  nextRun === false ? 'running' : 'none';

// The answer the session waits on: one that stands, filed a card, and is not approved yet.
const waitOf = (rows: ReadonlyArray<PlanAnswer>): Wait | null => {
  for (const { key, on } of WAITS) {
    const row = rows.find((candidate) => candidate.questionKey === key);
    const stored = row?.answer as (StoredIntent & StoredOverlap & StoredCommand) | null | undefined;
    if (row?.status === 'answered' && stored?.taskId !== undefined && stored.approved !== true) {
      return {
        key,
        on,
        taskId: stored.taskId,
        by: stored.confirmBy ?? 'patrick',
        wake: stored.confirmBy === 'lead' ? (stored.wake ?? legacyWake(stored.nextRun)) : null,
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
  return wait === null ? null : { taskId: wait.taskId, on: wait.on, by: wait.by, wake: wait.wake };
};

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

// Takes in the answer to the card the session waits on, when one has come.
const settle = async (pass: Pass): Promise<void> => {
  const { write, session, caller } = pass;
  const rows = await loadRows(write, session);
  const wait = waitOf(rows);
  if (wait === null) {
    // nothing to wait on (the answer row went missing): the session goes on
    await bump(pass, { status: 'open' });
    return;
  }
  const answer =
    wait.by === 'lead'
      ? await leadDecision(write, wait.taskId, caller.agentId)
      : await ownerDecision(write, wait.taskId);
  if (answer.state === 'waiting') return;
  if (wait.by === 'lead') await endLeadWatches(pass, wait.taskId);
  const what = WAIT_NAMES[wait.on];
  const who = wait.by === 'lead' ? 'Your lead' : 'The owner';
  if (answer.state === 'decided' && answer.decision === 'approved') {
    await putAnswer(
      write,
      { session, rows, key: wait.key },
      {
        status: 'answered',
        answer:
          wait.on === 'command'
            ? confirmedCommand(wait.stored as StoredCommand, wait.by)
            : { ...wait.stored, approved: true },
        note: null,
      },
    );
    const closed = await closeFiled(
      write,
      wait.taskId,
      `Approved; planning session ${session.id} goes on`,
      'done',
    );
    await bump(pass, { status: 'open' });
    pass.outcomes.push({
      kind: 'decided',
      on: wait.on,
      by: wait.by,
      approved: true,
      note: null,
      taskId: wait.taskId,
      closedAs: closedAs(closed),
    });
    await advance(pass);
    return;
  }
  const keys = reopenedBy(session.sequence, statesOf(rows), wait.key);
  const note = answer.note === null ? '' : `: ${answer.note}`;
  let why = `${who} rejected the ${what}${note}`;
  if (answer.state === 'withdrawn') {
    why =
      wait.by === 'lead'
        ? `The confirmation card was moved by someone other than your lead or the owner, which confirms nothing; it stays where it was put`
        : `The owner moved the approval card on without deciding${note}`;
  }
  await reopen(pass, rows, Array.isArray(keys) ? keys : [wait.key], (key) =>
    key === wait.key ? why : `Reopened because ${wait.key} was reopened`,
  );
  let closed: TaskStatus | null = null;
  if (answer.state === 'decided') {
    // the owner's rejection is their answer to the card, which ends done; a lead rejects by moving
    // the card anywhere but inProgress, which ends it cancelled
    closed = await closeFiled(
      write,
      wait.taskId,
      `Rejected; planning session ${session.id} reopened ${wait.key}`,
      wait.by === 'lead' ? 'cancelled' : 'done',
    );
  }
  await bump(pass, { status: 'open' });
  pass.outcomes.push({
    kind: 'decided',
    on: wait.on,
    by: wait.by,
    approved: false,
    note: answer.note,
    taskId: wait.taskId,
    closedAs: closedAs(closed),
  });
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
    const whose = wait?.by === 'lead' ? "your lead's" : "the owner's";
    const what = wait === null ? 'the proposed intent' : `the ${WAIT_NAMES[wait.on]}`;
    return `Plan session ${session.id} waits on ${whose} answer to card #${wait?.taskId ?? '?'}, ${what}. You are woken with the answer; then call plan_status to go on`;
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
  const step = await inBoardTransaction(caller.userId, async (write) => {
    const session = await findOwn(caller, id, write);
    const pass: Pass = { write, caller, session, outcomes: [], afterWrite, todos, plans, ended };
    if (session.status === 'awaiting') await settle(pass);
    const refused = await work(pass, await loadRows(write, session));
    return {
      session: viewOf(session, await loadRows(write, session)),
      refused,
      outcomes: pass.outcomes,
    };
  });
  publishTodos(caller.userId, todos);
  for (const plan of plans) publishPlan(caller.userId, plan);
  for (const { plan, from } of ended) {
    publishPlan(caller.userId, plan);
    tellFinished(caller.userId, plan, from);
  }
  // after the write commits; the board's own wake of its watchers is not awaited, so a session
  // started here usually, not provably, comes after it and is not also woken by the move that filed
  // its card; each step answers its own failure
  for (const next of afterWrite) await next();
  return withShown(caller, step);
};

const contextOf = (caller: PlanCaller, view: PlanSessionView): PlanContext => ({
  ...caller,
  answered: Object.fromEntries(
    view.answers
      .filter((row) => row.status === 'answered')
      .map((row) => [row.questionKey, row.answer]),
  ),
  planId: view.planId,
});

// What the hub shows with the current question, worked out after the write (reads.ts).
const shownFor = async (caller: PlanCaller, view: PlanSessionView): Promise<PlanShown | null> => {
  const shows = view.current === null ? undefined : questionOf(view.current.key)?.shows;
  if (shows === undefined) return null;
  const ctx = contextOf(caller, view);
  if (shows === 'overlap') {
    const flags = await overlapFlags(ctx);
    return {
      kind: 'overlap',
      flags: flags.map((flag) => ({ planId: flag.id, title: flag.title, shared: flag.shared })),
    };
  }
  const parked = await parkedFor(ctx);
  return 'unavailable' in parked
    ? { kind: 'unavailable', why: parked.unavailable }
    : { kind: 'parked', entries: parked.entries.map((entry) => entry.heading) };
};

const withShown = async (caller: PlanCaller, step: PlanStep): Promise<PlanStep> => {
  const { current } = step.session;
  if (current === null) return step;
  const shown = await shownFor(caller, step.session);
  return { ...step, session: { ...step.session, current: { ...current, shown } } };
};

export const startSession = async (caller: PlanCaller): Promise<PlanStep> => {
  const session = await PlanSession.create({
    userId: caller.userId,
    agentId: caller.agentId,
    sessionId: caller.sessionId,
    sequence: 'routing',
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
// waits on is cancelled (its lead's watches ended), and the plan row it created is cancelled when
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
      if (wait.by === 'lead') await endLeadWatches(pass, wait.taskId);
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

// What an R3 proposal files: the approval card, blocked on the owner, and the session waiting.
const fileIntent = async (pass: Pass, proposal: string): Promise<StoredIntent> => {
  const { write, caller, session } = pass;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const run = await Session.findOne({
    attributes: ['projectId'],
    where: { id: caller.sessionId, userId: caller.userId },
    transaction: write.transaction,
  });
  const title = `Approve intent: ${proposal}`;
  const task = await insertTask(write, actor, {
    title: title.length > 300 ? `${title.slice(0, 299)}…` : title,
    notes: [
      `Planning session ${session.id} proposes an intent for its plan and waits on your answer. The proposal is this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is that stored proposal, whatever the title and these notes say.`,
      '',
      "Approve it to make it the plan's intent. Reject it with a note to send the agent back to write the intent again; the note reaches the agent.",
    ].join('\n'),
    projectId: run?.projectId ?? null,
  });
  await fileForOwner(write, actor, task, `Approve or reject this proposed intent: ${proposal}`);
  await bump(pass, { status: 'awaiting' });
  pass.outcomes.push({
    kind: 'awaiting',
    on: 'intent',
    taskId: task.id,
    by: 'patrick',
    wake: null,
  });
  return { proposal, taskId: task.id };
};

// What an answer of `key` records beyond its row: R3's proposal files its approval card, O1
// writes the plan row and files its calls (rapid.ts recordOverlap), and O12's proposed stop rules
// file a card for the leader (rapid.ts recordCommand).
const recordAnswer = async (
  pass: Pass,
  rows: ReadonlyArray<PlanAnswer>,
  key: string,
  checked: unknown,
): Promise<unknown> => {
  const intent = v.safeParse(v.object({ proposal: v.string() }), checked);
  if (key === 'R3' && intent.success) return fileIntent(pass, intent.output.proposal);
  if (key === 'O1') {
    return recordOverlap(
      { ...pass, rows, bump: async (values) => bump(pass, values) },
      answeredIn(rows),
      v.parse(OverlapAnswerSchema, checked),
    );
  }
  if (
    key === 'O12' &&
    v.safeParse(v.object({ proposedStopRules: v.array(v.string()) }), checked).success
  ) {
    return recordCommand(
      { ...pass, rows, bump: async (values) => bump(pass, values) },
      v.parse(CommandAnswerSchema, checked),
    );
  }
  return checked;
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
    const answer = await recordAnswer(pass, rows, key, checked.answer);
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
