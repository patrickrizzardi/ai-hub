import { Op } from 'sequelize';
import type { TaskStatus } from '../../../shared/validation/Board';
import BoardPlan from '../../database/models/BoardPlan';
import Task from '../../database/models/Task';
import { closeFiled } from '../board/moves';
import { writePlan } from '../board/plans';
import type { Write } from '../board/write';

/*
 * The plan row an abandoned planning session leaves behind (sessions.ts abandonSession).
 *
 * The session's own cards are the ones the hub recorded as filed by it (tasks.planSessionId,
 * migration 67; rapid.ts fileForLeader): its confirmation cards for the leader. Nothing an agent
 * can write marks a card as the session's. A session's card that is still open (a withdrawn one,
 * moved by someone who could not decide it) is the session's own and goes with its plan.
 *
 * Serialization with card writes: the plan row is locked FOR UPDATE before the cards on it are
 * counted, and a card written to a plan (board/tasks.ts lockPlanForCard) takes a key-share lock on
 * that row, which waits for this one. A card whose write came first is counted; one that comes
 * after waits, and lands on the cancelled plan. The session's open cards are locked first, in id
 * order, then the plan: the card-then-plan order a card edit takes.
 */

// A plan an abandon may cancel: not started. A plan the owner moved on (inProgress, review, done,
// parked, blocked) is the owner's now.
const CANCELLABLE: ReadonlyArray<TaskStatus> = ['backlog', 'queued'];

export interface CancelledPlan {
  plan: BoardPlan;
  from: TaskStatus;
  // the session's own cards that were still open and were cancelled with the plan
  cards: Array<number>;
}

// Cancels the plan row `planId` when it is still cancellable and no card but the session's own is
// on it; answers it with the status it had, or null when the plan stays. Inside the caller's write.
export const cancelSessionPlan = async (
  write: Write,
  session: { id: number; planId: number | null },
): Promise<CancelledPlan | null> => {
  const { planId } = session;
  if (planId === null) return null;
  const { userId, transaction } = write;
  const open = await Task.findAll({
    attributes: ['id'],
    where: {
      userId,
      planId,
      planSessionId: session.id,
      status: { [Op.notIn]: ['done', 'cancelled'] },
    },
    order: [['id', 'ASC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const plan = await BoardPlan.findOne({
    attributes: ['id', 'status'],
    where: { id: planId, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (plan === null || !CANCELLABLE.includes(plan.status)) return null;
  const others = await Task.count({
    where: {
      userId,
      planId,
      [Op.or]: [{ planSessionId: null }, { planSessionId: { [Op.ne]: session.id } }],
    },
    transaction,
  });
  if (others > 0) return null;
  const { plan: cancelled, from } = await writePlan(transaction, userId, planId, {
    fields: { status: 'cancelled' },
  });
  for (const { id } of open) {
    await closeFiled(
      write,
      id,
      `Cancelled with its plan; planning session ${session.id} was abandoned`,
      'cancelled',
    );
  }
  return { plan: cancelled, from, cards: open.map(({ id }) => id) };
};
