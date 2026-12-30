import { Op } from 'sequelize';
import type { Transaction, WhereOptions } from 'sequelize';
import { sequelize } from '../../database/models';
import BoardPlan from '../../database/models/BoardPlan';
import Lesson from '../../database/models/Lesson';
import type { LessonAttributes } from '../../database/models/Lesson';
import LessonPlan from '../../database/models/LessonPlan';
import Session from '../../database/models/Session';
import Task from '../../database/models/Task';
import type { AarItemRef, StoredAar } from '../../../shared/validation/Aar';
import { AGENT_MOVES, LESSONS_PER_PLAN, OWNER_MOVES } from '../../../shared/validation/Lesson';
import type {
  LessonRecord,
  LessonReview,
  LessonStatus,
  LessonUpdate,
  LessonView,
} from '../../../shared/validation/Lesson';
import { publishRowUpdated } from '../library/rowUpdated';
import { delegateReach } from '../org/reach';
import { hasItem, itemLines } from './aarItems';
import { BoardError } from './errors';
import { assertSees } from './visibility';
import { oneView } from '../oneView';
import { findOwned } from '../findOwned';

/*
 * Lessons (shared/validation/Lesson.ts has the shapes, the statuses and who may move them).
 *
 * record: an agent writes one lesson with its `from` plan link in one transaction, so a lesson
 * never exists without the plan it came from (the database refuses a second `from` link). The plan
 * row is locked first, so two lessons recorded at once on one plan count each other: the fourth and
 * later on a plan are stored as parked. The card it came from must be one the agent sees, and the
 * session one of the user's.
 *
 * review: an agent approves or archives a pending or parked lesson written by an agent it leads
 * (its delegate lines reach the writer, org/reach.ts delegateReach); the owner moves a lesson by
 * the moves in Lesson.ts, against the version it read. Each write locks the lesson, bumps its
 * version and records who reviewed it: an approve or archive writes the reviewer, a move to applied
 * never does, and a move with no reason keeps the reason an earlier review gave.
 *
 * applied: the agent a lesson was sent to marks it applied (markLessonApplied), by the owner's move;
 * it is recorded in appliedByAgentId and the approver is kept, and the plan it was applied in is
 * linked as an `applied` plan in the same transaction. A move the lesson's status cannot take is a 409 with the
 * current lesson, and so is a stale version.
 *
 * send (lessonSend.ts drives it): readyToSend approves the lesson by the owner's move unless it is
 * approved already, refusing one sent before; recordSent stores the session it went to and when,
 * once, under the lesson's lock.
 *
 * Every write publishes the lesson as a rowUpdated `lesson` once its transaction has committed.
 * Nothing here deletes a lesson.
 */

export interface LessonWriter {
  agentId: number;
}

// Who moves a lesson: the owner, a lead reviewing (review_lesson), or the agent the lesson was sent
// to marking it applied (mark_lesson_applied), by the session it calls from.
type Reviewer =
  | { kind: 'owner' }
  | { kind: 'agent'; agentId: number }
  | { kind: 'applier'; agentId: number; sessionId: string };

const PARKED_REASON = `Its plan already had ${LESSONS_PER_PLAN} lessons, so this one was stored as parked`;

export const isToDecide = (
  lesson: Pick<Lesson, 'status' | 'cardTaskId' | 'dispatchedAt'>,
): boolean =>
  lesson.status === 'pending' ||
  lesson.status === 'parked' ||
  (lesson.status === 'approved' && lesson.cardTaskId === null && lesson.dispatchedAt === null);

// The lessons as views, in the order given, with their plan links and cards' projects read once for all of them.
export const viewsOf = async (
  userId: number,
  lessons: ReadonlyArray<Lesson>,
  transaction?: Transaction,
): Promise<Array<LessonView>> => {
  if (lessons.length === 0) return [];
  const links = await LessonPlan.findAll({
    where: { userId, lessonId: { [Op.in]: lessons.map((lesson) => lesson.id) } },
    order: [['planId', 'ASC']],
    ...(transaction === undefined ? {} : { transaction }),
  });
  const cardIds = lessons.flatMap(({ cardTaskId }) => (cardTaskId === null ? [] : [cardTaskId]));
  const cards =
    cardIds.length === 0
      ? []
      : await Task.findAll({
          attributes: ['id', 'projectId'],
          where: { userId, id: { [Op.in]: cardIds } },
          ...(transaction === undefined ? {} : { transaction }),
        });
  return lessons.map((lesson) => {
    const own = links.filter((link) => link.lessonId === lesson.id);
    const from = own.find((link) => link.kind === 'from');
    if (from === undefined) throw new Error(`Lesson ${lesson.id} has no from plan`);
    return {
      id: lesson.id,
      userId: lesson.userId,
      class: lesson.class,
      cause: lesson.cause,
      appliesWhen: lesson.appliesWhen,
      changeTargetKind: lesson.changeTargetKind,
      changeTarget: lesson.changeTarget,
      endState: lesson.endState,
      cost: lesson.cost,
      instanceTaskId: lesson.instanceTaskId,
      instanceSessionId: lesson.instanceSessionId,
      status: lesson.status,
      statusReason: lesson.statusReason,
      writtenByAgentId: lesson.writtenByAgentId,
      reviewedByKind: lesson.reviewedByKind,
      reviewedByAgentId: lesson.reviewedByAgentId,
      dispatchedSessionId: lesson.dispatchedSessionId,
      dispatchedAt: lesson.dispatchedAt?.toISOString() ?? null,
      appliedByAgentId: lesson.appliedByAgentId,
      fromPlanId: from.planId,
      appliedPlanIds: own.filter((link) => link.kind === 'applied').map((link) => link.planId),
      aarItem:
        lesson.aarItemKind === null || lesson.aarItemNumber === null
          ? null
          : { kind: lesson.aarItemKind, number: lesson.aarItemNumber },
      cardTaskId: lesson.cardTaskId,
      cardProjectId: cards.find((card) => card.id === lesson.cardTaskId)?.projectId ?? null,
      toDecide: isToDecide(lesson),
      reopensTo: lesson.status === 'archived' ? lesson.rejectedFromStatus : null,
      version: lesson.version,
      createdAt: lesson.createdAt.toISOString(),
      updatedAt: lesson.updatedAt.toISOString(),
    };
  });
};

export const viewOf = async (
  userId: number,
  lesson: Lesson,
  transaction?: Transaction,
): Promise<LessonView> =>
  oneView(
    async (rows) => viewsOf(userId, rows, transaction),
    lesson,
    () => new Error('A lesson has no view'),
  );

export const publishLesson = (userId: number, row: LessonView): void => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'lesson', row });
};

const assertItemExists = (planId: number, aar: StoredAar | null, item: AarItemRef): void => {
  if (aar === null) {
    throw new BoardError(
      `Plan ${planId} has no stored review yet, so a lesson cannot name the item ${item.kind} ${item.number}: submit_aar first, or leave aarItem out`,
      'invalid',
    );
  }
  if (!hasItem(aar, item)) {
    throw new BoardError(
      `Plan ${planId}'s review has no ${item.kind} item ${item.number}. Its items: ${itemLines(aar).join(' | ') || 'none'}`,
      'invalid',
    );
  }
};

export const recordLesson = async (
  userId: number,
  writer: LessonWriter,
  input: LessonRecord,
): Promise<LessonView> => {
  const view = await sequelize.transaction(async (transaction) => {
    const plan = await BoardPlan.findOne({
      attributes: ['id', 'aar'],
      where: { id: input.fromPlanId, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (plan === null) throw new BoardError(`Plan ${input.fromPlanId} not found`, 'invalid');
    const item = input.aarItem ?? null;
    if (item !== null) assertItemExists(plan.id, plan.aar, item);
    if (input.instanceTaskId !== undefined && input.instanceTaskId !== null) {
      await assertSees(userId, writer.agentId, input.instanceTaskId);
    }
    if (input.instanceSessionId !== undefined && input.instanceSessionId !== null) {
      const sessions = await Session.count({
        where: { id: input.instanceSessionId, userId },
        transaction,
      });
      if (sessions === 0) {
        throw new BoardError(`Session ${input.instanceSessionId} not found`, 'invalid');
      }
    }
    const earlier = await LessonPlan.count({
      where: { userId, planId: plan.id, kind: 'from' },
      transaction,
    });
    const parked = earlier >= LESSONS_PER_PLAN;
    const { fromPlanId: _from, aarItem: _aarItem, ...fields } = input;
    const lesson = await Lesson.create(
      {
        ...fields,
        cost: fields.cost ?? null,
        instanceTaskId: fields.instanceTaskId ?? null,
        instanceSessionId: fields.instanceSessionId ?? null,
        aarItemKind: item?.kind ?? null,
        aarItemNumber: item?.number ?? null,
        userId,
        writtenByAgentId: writer.agentId,
        status: parked ? 'parked' : 'pending',
        statusReason: parked ? PARKED_REASON : null,
      },
      { transaction },
    );
    await LessonPlan.create(
      { lessonId: lesson.id, planId: plan.id, userId, kind: 'from' },
      { transaction },
    );
    return viewOf(userId, lesson, transaction);
  });
  publishLesson(userId, view);
  return view;
};

// What a move writes about who made it: an applier is recorded apart and an applied move keeps the approver.
const reviewerColumns = (reviewer: Reviewer, status: LessonStatus): Partial<LessonAttributes> => {
  if (reviewer.kind === 'applier') return { appliedByAgentId: reviewer.agentId };
  if (status === 'applied') return {};
  return {
    reviewedByKind: reviewer.kind,
    reviewedByAgentId: reviewer.kind === 'agent' ? reviewer.agentId : null,
  };
};

/*
 * Whether `sessionId` is the session the lesson was sent to or one of its hand_off successors
 * (sessions.replacedBySessionId, followed down the chain). O(chain length) queries, the chain being
 * a handful of sessions; a visited set stops a cycle.
 */
const inSendChain = async (
  userId: number,
  sentTo: string,
  sessionId: string,
  transaction: Transaction,
): Promise<boolean> => {
  const seen = new Set<string>();
  let next: string | null = sentTo;
  while (next !== null && !seen.has(next)) {
    if (next === sessionId) return true;
    seen.add(next);
    const session: Session | null = await Session.findOne({
      attributes: ['replacedBySessionId'],
      where: { id: next, userId },
      transaction,
    });
    next = session?.replacedBySessionId ?? null;
  }
  return false;
};

// Refuses unless the lesson was sent to the applier's session or a successor of it.
const assertSentTo = async (
  userId: number,
  lesson: Lesson,
  sessionId: string,
  transaction: Transaction,
): Promise<void> => {
  if (lesson.dispatchedAt === null) {
    throw new BoardError(
      `Lesson ${lesson.id} was never sent to an agent: the owner sends it first, or marks it applied himself`,
      'invalid',
    );
  }
  if (
    lesson.dispatchedSessionId === null ||
    !(await inSendChain(userId, lesson.dispatchedSessionId, sessionId, transaction))
  ) {
    throw new BoardError(
      `You may mark applied only a lesson the owner sent to your session or the session you took over from, and lesson ${lesson.id} was not`,
      'invalid',
    );
  }
};

const keptReason = (lesson: Lesson): string | null =>
  lesson.reviewedByKind === null ? null : lesson.statusReason;

// Locks the lesson, checks the version when one is given and the move, and writes it. An applier
// finding the lesson in the status asked for changes nothing (`changed` false).
interface LessonChange {
  status: LessonStatus;
  reason?: string | undefined;
  version?: number | undefined;
  appliedPlanId?: number | undefined;
}

const moveLessonWithOutcome = async (
  userId: number,
  id: number,
  reviewer: Reviewer,
  change: LessonChange,
): Promise<{ view: LessonView; changed: boolean }> => {
  const outcome = await sequelize.transaction(async (transaction) => {
    const lesson = await Lesson.findOne({
      where: { id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (lesson === null) throw new BoardError('Lesson not found', 'notFound');
    if (reviewer.kind === 'agent' && !(await leads(userId, reviewer.agentId, lesson))) {
      throw new BoardError(
        `You may review only a lesson written by an agent you lead, and lesson ${id} was not`,
        'invalid',
      );
    }
    if (reviewer.kind === 'applier') {
      await assertSentTo(userId, lesson, reviewer.sessionId, transaction);
      if (lesson.status === change.status) {
        return { view: await viewOf(userId, lesson, transaction), changed: false };
      }
    }
    const current = async (): Promise<LessonView> => viewOf(userId, lesson, transaction);
    if (change.version !== undefined && lesson.version !== change.version) {
      throw new BoardError('This lesson changed since you loaded it', 'conflict', await current());
    }
    const moves = (reviewer.kind === 'agent' ? AGENT_MOVES : OWNER_MOVES)[lesson.status] ?? [];
    if (!moves.includes(change.status)) {
      throw new BoardError(
        `Lesson ${id} is ${lesson.status}, so it cannot be moved to ${change.status}`,
        'conflict',
        await current(),
      );
    }
    if (change.appliedPlanId !== undefined) {
      const plans = await BoardPlan.count({
        where: { id: change.appliedPlanId, userId },
        transaction,
      });
      if (plans === 0) throw new BoardError(`Plan ${change.appliedPlanId} not found`, 'invalid');
      await LessonPlan.create(
        { lessonId: lesson.id, planId: change.appliedPlanId, userId, kind: 'applied' },
        { transaction },
      );
    }
    await lesson.update(
      {
        status: change.status,
        statusReason: change.reason ?? keptReason(lesson),
        rejectedFromStatus: null,
        rejectedFromReason: null,
        ...reviewerColumns(reviewer, change.status),
        version: lesson.version + 1,
      },
      { transaction },
    );
    return { view: await current(), changed: true };
  });
  if (outcome.changed) publishLesson(userId, outcome.view);
  return outcome;
};

const moveLesson = async (
  userId: number,
  id: number,
  reviewer: Reviewer,
  change: LessonChange,
): Promise<LessonView> => (await moveLessonWithOutcome(userId, id, reviewer, change)).view;

// Whether the agent's delegate lines reach the lesson's writer. A lesson whose writer is gone has
// no lead to review it; the owner still can.
const leads = async (userId: number, agentId: number, lesson: Lesson): Promise<boolean> => {
  if (lesson.writtenByAgentId === null) return false;
  const { targets } = await delegateReach(userId, agentId);
  return targets.some((target) => target.agentId === lesson.writtenByAgentId);
};

export const reviewLessonAsAgent = async (
  userId: number,
  agentId: number,
  id: number,
  review: LessonReview,
): Promise<LessonView> => moveLesson(userId, id, { kind: 'agent', agentId }, review);

/*
 * mark_lesson_applied: the agent the owner sent the lesson to marks it applied, from the session it
 * was sent to or a hand_off successor of it, by the owner's approved -> applied move. It never
 * writes the approver. `alreadyApplied` says the lesson was applied before this call.
 */
export const markLessonApplied = async (
  userId: number,
  applier: { agentId: number; sessionId: string },
  request: { id: number; planId: number },
): Promise<{ view: LessonView; alreadyApplied: boolean }> => {
  const { view, changed } = await moveLessonWithOutcome(
    userId,
    request.id,
    { kind: 'applier', ...applier },
    { status: 'applied', appliedPlanId: request.planId },
  );
  return { view, alreadyApplied: !changed };
};

export const updateLesson = async (
  userId: number,
  id: number,
  update: LessonUpdate,
): Promise<LessonView> =>
  moveLesson(userId, id, { kind: 'owner' }, { ...update, appliedPlanId: update.planId });

const sentAlready = (id: number): string => `Lesson ${id} was sent to an agent already`;

/*
 * The lesson the owner is about to send, approved: a stale version or a lesson sent before is a 409
 * with the current lesson; an approved one is returned as it is, and any other is moved to approved
 * by the owner's moves (an applied one cannot be, which is the same 409 a PATCH gets). `approvedNow`
 * says whether this call approved it.
 */
export const readyToSend = async (
  userId: number,
  id: number,
  version: number,
): Promise<{ view: LessonView; approvedNow: boolean }> => {
  const lesson = await findOwned(
    Lesson,
    { id, userId },
    () => new BoardError('Lesson not found', 'notFound'),
  );
  if (lesson.version !== version) {
    throw new BoardError(
      'This lesson changed since you loaded it',
      'conflict',
      await viewOf(userId, lesson),
    );
  }
  if (lesson.dispatchedAt !== null) {
    throw new BoardError(sentAlready(id), 'conflict', await viewOf(userId, lesson));
  }
  if (lesson.status === 'approved') {
    return { view: await viewOf(userId, lesson), approvedNow: false };
  }
  const view = await moveLesson(userId, id, { kind: 'owner' }, { status: 'approved', version });
  return { view, approvedNow: true };
};

// Stores where the lesson was sent and when, once; a lesson sent meanwhile is a 409 with it.
export const recordSent = async (
  userId: number,
  id: number,
  sessionId: string,
): Promise<LessonView> => {
  const view = await sequelize.transaction(async (transaction) => {
    const lesson = await Lesson.findOne({
      where: { id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (lesson === null) throw new BoardError('Lesson not found', 'notFound');
    if (lesson.dispatchedAt !== null) {
      throw new BoardError(sentAlready(id), 'conflict', await viewOf(userId, lesson, transaction));
    }
    await lesson.update(
      { dispatchedSessionId: sessionId, dispatchedAt: new Date(), version: lesson.version + 1 },
      { transaction },
    );
    return viewOf(userId, lesson, transaction);
  });
  publishLesson(userId, view);
  return view;
};

// The pending and parked lessons written by the agents this agent leads, oldest first.
export const reviewableLessons = async (
  userId: number,
  agentId: number,
): Promise<Array<LessonView>> => {
  const writers = (await delegateReach(userId, agentId)).targets.map((target) => target.agentId);
  if (writers.length === 0) return [];
  const lessons = await Lesson.findAll({
    where: {
      userId,
      status: { [Op.in]: ['pending', 'parked'] },
      writtenByAgentId: { [Op.in]: writers },
    },
    order: [['id', 'ASC']],
  });
  return viewsOf(userId, lessons);
};

// The user's lessons, newest first; `planId` matches a lesson linked to that plan either way.
export const findLessons = async (
  userId: number,
  filter: { status?: LessonStatus | undefined; planId?: number | undefined },
): Promise<Array<LessonView>> => {
  const where: WhereOptions = {
    userId,
    ...(filter.status === undefined ? {} : { status: filter.status }),
  };
  if (filter.planId !== undefined) {
    const linked = await LessonPlan.findAll({
      attributes: ['lessonId'],
      where: { userId, planId: filter.planId },
    });
    Object.assign(where, { id: { [Op.in]: linked.map((link) => link.lessonId) } });
  }
  const lessons = await Lesson.findAll({
    where,
    order: [
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
  });
  return viewsOf(userId, lessons);
};

export const findLesson = async (userId: number, id: number): Promise<LessonView> => {
  const lesson = await findOwned(
    Lesson,
    { id, userId },
    () => new BoardError('Lesson not found', 'notFound'),
  );
  return viewOf(userId, lesson);
};
