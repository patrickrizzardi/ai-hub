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
} from '../../../shared/planning/engine';
import type { AnswerStates } from '../../../shared/planning/engine';
import { routeOf } from '../../../shared/planning/route';
import { questions } from '../../../shared/planning/sequences';
import type { SequenceName } from '../../../shared/planning/sequences';
import type { TaskTodoView } from '../../../shared/validation/Board';
import type {
  PlanOutcome,
  PlanSessionView,
  PlanStep,
} from '../../../shared/validation/PlanSession';
import PlanAnswer from '../../database/models/PlanAnswer';
import type { PlanAnswerAttributes } from '../../database/models/PlanAnswer';
import PlanSession from '../../database/models/PlanSession';
import type { PlanSessionAttributes } from '../../database/models/PlanSession';
import Session from '../../database/models/Session';
import { closeFiled, fileForOwner, ownerDecision } from '../board/moves';
import { insertTask } from '../board/tasks';
import { publishTodos } from '../board/todos';
import { inBoardTransaction } from '../board/write';
import type { Write } from '../board/write';
import { checkAnswer } from './checks';
import { finishers } from './finish';
import type { PlanCaller } from './finish';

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
 * R3's proposal: the session files a card "Approve intent: <text>" blocked on the owner
 * (board/moves.ts fileForOwner) and waits (status awaiting). The owner's decision on that card wakes
 * the agent's run (sessions/boardWake.ts); the next call of any planning tool on the session reads
 * the decision (ownerDecision): approved, R3 stands and the card is closed as done; rejected, R3
 * reopens with the owner's note and the card is closed too; moved on without a decision, R3
 * reopens and the card is left where the owner put it.
 */

export class PlanningError extends Error {
  override readonly name = 'PlanningError';
}

const ORDER = new Map(questions.map((question, index) => [question.key, index]));

const statesOf = (rows: ReadonlyArray<PlanAnswer>): AnswerStates =>
  Object.fromEntries(
    rows.map((row) => [row.questionKey, { status: row.status, answer: row.answer }]),
  );

const loadRows = async (write: Write, session: PlanSession): Promise<Array<PlanAnswer>> =>
  PlanAnswer.findAll({
    where: { planSessionId: session.id, userId: write.userId },
    transaction: write.transaction,
  });

const intentOf = (rows: ReadonlyArray<PlanAnswer>): StoredIntent | null => {
  const row = rows.find((candidate) => candidate.questionKey === 'R3');
  return row === undefined || row.answer === null ? null : (row.answer as StoredIntent);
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
    awaitingTaskId: session.status === 'awaiting' ? (intentOf(rows)?.taskId ?? null) : null,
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
        : { key: current.key, title: current.title, ask: current.ask, shape: current.shape },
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
  todos: Array<TaskTodoView>;
}

const bump = async (pass: Pass, values: Partial<PlanSessionAttributes> = {}): Promise<void> => {
  await pass.session.update(
    { ...values, version: pass.session.version + 1 },
    { transaction: pass.write.transaction },
  );
};

// Finishes the session's sequence while nothing it needs is open; a finisher that moves the session
// to the next sequence has that one checked too.
const advance = async (pass: Pass): Promise<void> => {
  for (;;) {
    const { session } = pass;
    if (session.status !== 'open') return;
    const rows = await loadRows(pass.write, session);
    const sequence: SequenceName = session.sequence;
    if (!isFinished(sequence, statesOf(rows))) return;
    const before = session.sequence;
    await finishers[sequence]({ ...pass, rows, bump: async (values) => bump(pass, values) });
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

// Takes in the owner's answer to a proposed intent, when one has come.
const settle = async (pass: Pass): Promise<void> => {
  const { write, session } = pass;
  const rows = await loadRows(write, session);
  const intent = intentOf(rows);
  if (intent?.taskId === undefined) {
    // nothing to wait on (the answer row went missing): the session goes on
    await bump(pass, { status: 'open' });
    return;
  }
  const answer = await ownerDecision(write, intent.taskId);
  if (answer.state === 'waiting') return;
  if (answer.state === 'decided' && answer.decision === 'approved') {
    await putAnswer(
      write,
      { session, rows, key: 'R3' },
      {
        status: 'answered',
        answer: { ...intent, approved: true } satisfies StoredIntent,
        note: null,
      },
    );
    await closeFiled(write, intent.taskId, `Approved; planning session ${session.id} goes on`);
    await bump(pass, { status: 'open' });
    pass.outcomes.push({ kind: 'decided', approved: true, note: null });
    await advance(pass);
    return;
  }
  const keys = reopenedBy(session.sequence, statesOf(rows), 'R3');
  const why =
    answer.state === 'decided'
      ? `The owner rejected the proposed intent${answer.note === null ? '' : `: ${answer.note}`}`
      : `The owner moved the approval card on without deciding${answer.note === null ? '' : `: ${answer.note}`}`;
  await reopen(pass, rows, Array.isArray(keys) ? keys : ['R3'], (key) =>
    key === 'R3' ? why : 'Reopened because R3 was reopened',
  );
  if (answer.state === 'decided') {
    await closeFiled(write, intent.taskId, `Rejected; planning session ${session.id} reopened R3`);
  }
  await bump(pass, { status: 'open' });
  pass.outcomes.push({ kind: 'decided', approved: false, note: answer.note });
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
    const taskId = intentOf(rows)?.taskId;
    return `Plan session ${session.id} waits on the owner's answer to card #${taskId ?? '?'}, the proposed intent. You are woken with the answer; then call plan_status to go on`;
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
  const step = await inBoardTransaction(caller.userId, async (write) => {
    const session = await findOwn(caller, id, write);
    const pass: Pass = { write, caller, session, outcomes: [], todos };
    if (session.status === 'awaiting') await settle(pass);
    const refused = await work(pass, await loadRows(write, session));
    return {
      session: viewOf(session, await loadRows(write, session)),
      refused,
      outcomes: pass.outcomes,
    };
  });
  publishTodos(caller.userId, todos);
  return step;
};

export const startSession = async (caller: PlanCaller): Promise<PlanStep> => {
  const session = await PlanSession.create({
    userId: caller.userId,
    agentId: caller.agentId,
    sessionId: caller.sessionId,
    sequence: 'routing',
  });
  return { session: viewOf(session, []), refused: null, outcomes: [] };
};

// The session as it stands, with any owner's answer it waited on taken in.
export const readSession = async (caller: PlanCaller, id: number): Promise<PlanStep> =>
  inSession(caller, id, async () => Promise.resolve(null));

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
      `Planning session ${session.id} proposes this intent for its plan and waits on your answer:`,
      '',
      proposal,
      '',
      "Approve it to make it the plan's intent. Reject it with a note to send the agent back to write the intent again; the note reaches the agent.",
    ].join('\n'),
    projectId: run?.projectId ?? null,
  });
  await fileForOwner(write, actor, task, 'Approve or reject the proposed intent');
  await bump(pass, { status: 'awaiting' });
  pass.outcomes.push({ kind: 'awaiting', taskId: task.id });
  return { proposal, taskId: task.id };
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
      Promise.resolve(closedText(pass.session, rows)),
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
  const checked = await checkAnswer(caller, question, raw);
  if ('refused' in checked) return refuse(`${key} refused: ${checked.refused}`);
  return inSession(caller, id, async (pass, rows) => {
    const closed = closedText(pass.session, rows);
    if (closed !== null) return closed;
    if (pass.session.version !== before.session.version) {
      return 'The session changed while your answer was being checked; nothing was saved. Read plan_status and answer again';
    }
    const intent = v.safeParse(v.object({ proposal: v.string() }), checked.answer);
    const answer =
      key === 'R3' && intent.success
        ? await fileIntent(pass, intent.output.proposal)
        : checked.answer;
    await putAnswer(
      pass.write,
      { session: pass.session, rows, key },
      { status: 'answered', answer, note: null },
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
