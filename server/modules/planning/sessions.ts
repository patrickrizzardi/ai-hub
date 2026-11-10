import { Op } from 'sequelize';
import * as v from 'valibot';
import { StoredHardToUndoSchema } from '../../../shared/planning/answers';
import type { StoredHardToUndo, StoredIntent } from '../../../shared/planning/answers';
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
import { OverlapAnswerSchema } from '../../../shared/planning/rapid';
import { questions } from '../../../shared/planning/sequences';
import type { SequenceName } from '../../../shared/planning/sequences';
import type { TaskStatus, TaskTodoView } from '../../../shared/validation/Board';
import type {
  PlanOutcome,
  PlanSessionView,
  PlanStep,
  PlanWait,
} from '../../../shared/validation/PlanSession';
import type BoardPlan from '../../database/models/BoardPlan';
import PlanAnswer from '../../database/models/PlanAnswer';
import type { PlanAnswerAttributes } from '../../database/models/PlanAnswer';
import PlanSession from '../../database/models/PlanSession';
import type { PlanSessionAttributes } from '../../database/models/PlanSession';
import Session from '../../database/models/Session';
import { closeFiled, fileForOwner, ownerDecision } from '../board/moves';
import { publishPlan, tellFinished } from '../board/plans';
import { insertTask } from '../board/tasks';
import { publishTodos } from '../board/todos';
import { inBoardTransaction } from '../board/write';
import type { Write } from '../board/write';
import { cancelSessionPlan } from './abandon';
import { openLine } from './parent';
import { checkAnswer } from './checks';
import { answeredIn, finishers } from './finish';
import type { PlanCaller } from './finish';
import { statesOf, WAIT_NAMES, WAITS } from './lookups';
import { recordOverlap } from './rapid';
import { contextOf, withShown } from './shown';
import { pastRoundCap } from '../../../shared/planning/experiment';
import type { StoredDecisionRule } from '../../../shared/planning/experiment';
import { capText, cents, StoredConstraintsSchema } from '../../../shared/planning/strategic';
import type { StoredConstraints } from '../../../shared/planning/strategic';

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
 * fileForOwner), S1's a card "Approve mission: <text>", S2's proposed spend cap a card "Approve
 * spend cap: <cap>", and R5's list of hard-to-undo items a card "Approve hard-to-undo items" naming
 * each one, the only approval of a plan's risk. (The commit's own "Approve plan" card is no wait of
 * the session: approvalCard.ts.) The session waits (status awaiting) on that card,
 * whose id the answer stores. The owner's answer wakes the agent's run (sessions/boardWake.ts); the
 * next call of any planning tool on the session reads it (ownerDecision): approved, the answer
 * stands and the card is closed as done; rejected, the answer and those built on it reopen with the
 * note and the card is closed too (done, the rejection being their answer); moved on without a
 * decision, they reopen and the card is left where it was put. What is approved is the stored
 * answer, which the card shows in its blocked reason, written by the hub (fileIntent and fileRisk
 * here). O1's overlap calls need no approval: they stand as the planner's.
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

interface Wait {
  key: string;
  on: PlanWait;
  taskId: number;
  stored: StoredIntent | StoredHardToUndo;
}

// The answer the session waits on: one that stands, filed a card, and is not approved yet.
const waitOf = (rows: ReadonlyArray<PlanAnswer>): Wait | null => {
  for (const { key, on } of WAITS) {
    const row = rows.find((candidate) => candidate.questionKey === key);
    const stored = row?.answer as (StoredIntent & StoredHardToUndo) | null | undefined;
    if (row?.status === 'answered' && stored?.taskId !== undefined && stored.approved !== true) {
      return { key, on, taskId: stored.taskId, stored };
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
  return wait === null ? null : { taskId: wait.taskId, on: wait.on };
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
  const { write, session } = pass;
  const rows = await loadRows(write, session);
  const wait = waitOf(rows);
  if (wait === null) {
    // nothing to wait on (the answer row went missing): the session goes on
    await bump(pass, { status: 'open' });
    return;
  }
  const answer = await ownerDecision(write, wait.taskId);
  if (answer.state === 'waiting') return;
  const what = WAIT_NAMES[wait.on];
  if (answer.state === 'decided' && answer.decision === 'approved') {
    await putAnswer(
      write,
      { session, rows, key: wait.key },
      {
        status: 'answered',
        answer: { ...wait.stored, approved: true },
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
  const why =
    answer.state === 'withdrawn'
      ? `The owner moved the approval card on without deciding${note}`
      : `The owner rejected the ${what}${note}`;
  await reopen(pass, rows, Array.isArray(keys) ? keys : [wait.key], (key) =>
    key === wait.key ? why : `Reopened because ${wait.key} was reopened`,
  );
  let closed: TaskStatus | null = null;
  if (answer.state === 'decided') {
    // the owner's rejection is their answer to the card, which ends done
    closed = await closeFiled(
      write,
      wait.taskId,
      `Rejected; planning session ${session.id} reopened ${wait.key}`,
      'done',
    );
  }
  await bump(pass, { status: 'open' });
  pass.outcomes.push({
    kind: 'decided',
    on: wait.on,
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
    const what = wait === null ? 'the proposed intent' : `the ${WAIT_NAMES[wait.on]}`;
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
    tellFinished(caller.userId, plan, from, `agent #${caller.agentId}, abandoning planning`);
  }
  // after the write commits; the board's own wake of its watchers is not awaited, so a session
  // started here usually, not provably, comes after it and is not also woken by the move that filed
  // its card; each step answers its own failure
  for (const next of afterWrite) await next();
  return withShown(caller, step);
};

// The parent plan and line a session is opened on (plan_start), both or neither.
export interface StartLine {
  parentPlanId: number;
  lineKey: string;
}

/*
 * Opens a session: on the routing questions, or on a strategic plan's line of effort, which plans
 * the line's child just in time (parent.ts openLine says when it may): an experiment line goes
 * straight to the experiment questions, and a rapid line to routing, which then always goes on to
 * the rapid questions (finish.ts).
 */
export const startSession = async (caller: PlanCaller, line?: StartLine): Promise<PlanStep> => {
  const parent =
    line === undefined ? null : await openLine(caller, line.parentPlanId, line.lineKey);
  const session = await PlanSession.create({
    userId: caller.userId,
    agentId: caller.agentId,
    sessionId: caller.sessionId,
    sequence: parent?.line.childType === 'experiment' ? 'experiment' : 'routing',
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

// Files an approval card, blocked on the owner, for the session's own answer, and makes the session
// wait on it. The hub writes the reason from the stored answer, so what the owner approves is that
// answer whatever the title and notes say. The card records the session that filed it
// (tasks.planSessionId).
const fileApproval = async (
  pass: Pass,
  card: { on: PlanWait; title: string; notes: string; reason: string },
): Promise<number> => {
  const { write, caller, session } = pass;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const run = await Session.findOne({
    attributes: ['projectId'],
    where: { id: caller.sessionId, userId: caller.userId },
    transaction: write.transaction,
  });
  const task = await insertTask(
    write,
    actor,
    {
      title: card.title.length > 300 ? `${card.title.slice(0, 299)}…` : card.title,
      notes: card.notes,
      projectId: run?.projectId ?? null,
    },
    { planSessionId: session.id },
  );
  await fileForOwner(write, actor, task, card.reason);
  await bump(pass, { status: 'awaiting' });
  pass.outcomes.push({ kind: 'awaiting', on: card.on, taskId: task.id });
  return task.id;
};

// What an R3 proposal files: the approval card, blocked on the owner, and the session waiting.
const fileIntent = async (pass: Pass, proposal: string): Promise<StoredIntent> => {
  const taskId = await fileApproval(pass, {
    on: 'intent',
    title: `Approve intent: ${proposal}`,
    notes: [
      `Planning session ${pass.session.id} proposes an intent for its plan and waits on your answer. The proposal is this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is that stored proposal, whatever the title and these notes say.`,
      '',
      "Approve it to make it the plan's intent. Reject it with a note to send the agent back to write the intent again; the note reaches the agent.",
    ].join('\n'),
    reason: `Approve or reject this proposed intent: ${proposal}`,
  });
  return { proposal, taskId };
};

// What an S1 proposal files: the approval card for the goal's mission, and the session waiting.
const fileMission = async (pass: Pass, proposal: string): Promise<StoredIntent> => {
  const taskId = await fileApproval(pass, {
    on: 'mission',
    title: `Approve mission: ${proposal}`,
    notes: [
      `Planning session ${pass.session.id} proposes the mission of a strategic plan and waits on your answer. The proposal is this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is that stored proposal, whatever the title and these notes say.`,
      '',
      "Approve it to make it the plan's intent. Reject it with a note to send the agent back to write it again; the note reaches the agent.",
    ].join('\n'),
    reason: `Approve or reject this proposed mission: ${proposal}`,
  });
  return { proposal, taskId };
};

// What an S2 proposal files: the approval card for the plan's spend cap, and the session waiting.
const fileCap = async (pass: Pass, answer: StoredConstraints): Promise<{ taskId: number }> => {
  const cap = answer.spendCap;
  const taskId = await fileApproval(pass, {
    on: 'cap',
    title: `Approve spend cap: ${capText(cap)}`,
    notes: [
      `Planning session ${pass.session.id} proposes the spend cap of a strategic plan: the most the plan and its child plans may commit. It waits on your answer. The cap and the planner's reasoning are this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is that stored cap, whatever the title and these notes say.`,
      '',
      "Approve it to make it the plan's spend cap. Reject it with a note (the cap you want, or no paid spend) to send the agent back to answer again; the note reaches the agent.",
    ].join('\n'),
    reason: `Approve or reject this proposed spend cap: ${capText(cap)}${cents(cap.committed) > 0 ? `, ${cap.committed} committed already` : ''}. The planner's reasoning: ${cap.proposal ?? ''}`,
  });
  return { taskId };
};

// What an E4 round past its line's round cap files: one approval card, and the session waiting.
const fileRound = async (pass: Pass, rule: StoredDecisionRule): Promise<StoredDecisionRule> => {
  const taskId = await fileApproval(pass, {
    on: 'round',
    title: `Approve round ${rule.round} of line ${pass.session.lineKey ?? ''}, past its cap of ${rule.lineCap}`,
    notes: [
      `Planning session ${pass.session.id} plans round ${rule.round} of line ${pass.session.lineKey ?? ''} of plan #${pass.session.parentPlanId ?? '?'}, past the line's round cap of ${rule.lineCap}, and waits on your answer. The round and its cost are this card's blocked reason, written by the hub from the stored answer.`,
      '',
      'Approve to let the round go on. Reject with a note to send the agent back to its decision rule; the note reaches the agent.',
    ].join('\n'),
    reason: `Approve or reject round ${rule.round} of line ${pass.session.lineKey ?? ''}, past its round cap of ${rule.lineCap}, costing ${rule.cost.amount} ${rule.cost.currency}`,
  });
  return { ...rule, taskId };
};

// What an R5 list of items files: one approval card naming each item, and the session waiting. The
// owner approves the risk once, here; the cards that carry the items out need no approval of their
// own.
const fileRisk = async (pass: Pass, answer: StoredHardToUndo): Promise<StoredHardToUndo> => {
  const items = (answer.items ?? []).map(
    (item, index) => `${index + 1}. ${item.what} (${item.kind})`,
  );
  const taskId = await fileApproval(pass, {
    on: 'risk',
    title: `Approve hard-to-undo items: ${items.length === 1 ? '1 item' : `${items.length} items`}`,
    notes: [
      `Planning session ${pass.session.id} found work that is hard to undo and waits on your answer. The items are this card's blocked reason, which the hub wrote from the answer the session stored; what you approve is those stored items, whatever the title and these notes say.`,
      '',
      'Approve to let the plan go on and carry them out. Reject with a note to send the agent back to answer the question again; the note reaches the agent.',
    ].join('\n'),
    reason: `Approve or reject these hard-to-undo items:\n${items.join('\n')}`,
  });
  return { ...answer, taskId };
};

// What an answer of `key` records beyond its row: R3's, S1's and S2's proposals file their approval
// cards, an E4 round past its cap and R5's items file theirs, and O1 writes the plan row (rapid.ts
// recordOverlap).
const recordAnswer = async (
  pass: Pass,
  rows: ReadonlyArray<PlanAnswer>,
  key: string,
  checked: unknown,
): Promise<unknown> => {
  const intent = v.safeParse(v.object({ proposal: v.string() }), checked);
  if (key === 'R3' && intent.success) return fileIntent(pass, intent.output.proposal);
  if (key === 'S1' && intent.success) {
    return { ...(checked as object), ...(await fileMission(pass, intent.output.proposal)) };
  }
  if (key === 'S2') {
    const constraints = v.parse(StoredConstraintsSchema, checked);
    if (constraints.spendCap.proposal !== undefined) {
      return { ...(checked as object), ...(await fileCap(pass, constraints)) };
    }
  }
  if (key === 'E4') {
    const rule = checked as StoredDecisionRule;
    if (pastRoundCap(rule.round, rule.lineCap)) return fileRound(pass, rule);
  }
  const risk = v.safeParse(StoredHardToUndoSchema, checked);
  if (key === 'R5' && risk.success && (risk.output.items?.length ?? 0) > 0) {
    return fileRisk(pass, risk.output);
  }
  if (key === 'O1') {
    return recordOverlap(
      { ...pass, rows, bump: async (values) => bump(pass, values) },
      answeredIn(rows),
      v.parse(OverlapAnswerSchema, checked),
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
