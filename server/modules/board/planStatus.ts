import { QueryTypes } from 'sequelize';
import BoardPlan from '../../database/models/BoardPlan';
import { sequelize } from '../../database/models';
import type { TaskStatus } from '../../../shared/validation/Board';
import { publishPlan, tellFinished } from './planEvents';
import type { Write } from './write';

/*
 * A plan's status follows its cards, with nobody touching it. syncPlanStatus runs inside the write
 * that changed a card (write.ts setStatus, a card created on the plan, a card moved onto or off it),
 * so the plan and the card change in one transaction. The plan's row is locked, and its cards are
 * counted after that lock is taken, so two cards closing at once each see the other closed.
 *
 *  1. The first card to start (inProgress, needsReview, inReview or done) moves a backlog or queued
 *     plan to inProgress.
 *  2. Every card done or cancelled with at least one done moves the plan to done; every card
 *     cancelled moves it to cancelled.
 *  3. A card reopened on a done or cancelled plan, or a card added to one the hub derived, moves it
 *     back to inProgress.
 *  4. A plan with no cards does not change.
 *  5. A plan awaiting the owner's approval, or rejected by the owner, does not change.
 *  6. A status set by hand (boardPlans.statusByHand: the owner's edit, an agent's archive_plan) is
 *     not overridden by a card move, except by a reopen of a card (rule 3). Whenever the hub moves
 *     the plan, the status is the hub's again and statusByHand goes false.
 *
 * A plan that moved into done or cancelled is told to the onPlanFinished listeners after the commit,
 * which wakes its watchers; every moved plan is published to the owner's open clients. Plans of other
 * statuses (parked, blocked, needsReview, inReview) are not the hub's to move.
 */

const CLOSED_CARD: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];
const STARTED_CARD: ReadonlyArray<TaskStatus> = ['inProgress', 'needsReview', 'inReview', 'done'];
const DERIVED_FROM: ReadonlyArray<TaskStatus> = ['backlog', 'queued', 'inProgress'];

export interface CardCounts {
  total: number;
  closed: number;
  done: number;
  started: number;
}

export interface PlanState {
  status: TaskStatus;
  statusByHand: boolean;
  approval: 'pending' | 'approved' | 'rejected' | null;
}

// Whether a card change is a card leaving done or cancelled for an open status.
export const isReopen = (from: TaskStatus | null, to: TaskStatus): boolean =>
  from !== null && CLOSED_CARD.includes(from) && !CLOSED_CARD.includes(to);

/*
 * The status the plan moves to, or null when it stays. Pure; O(1) time and memory.
 * `reopened`: the change that triggered this reopened a card.
 */
export const nextPlanStatus = (
  plan: PlanState,
  counts: CardCounts,
  reopened: boolean,
): TaskStatus | null => {
  if (plan.approval === 'pending' || plan.approval === 'rejected') return null;
  if (counts.total === 0) return null;
  const allClosed = counts.closed === counts.total;
  const finished: TaskStatus = counts.done > 0 ? 'done' : 'cancelled';
  if (CLOSED_CARD.includes(plan.status)) {
    if (!allClosed) return reopened || !plan.statusByHand ? 'inProgress' : null;
    return plan.statusByHand || plan.status === finished ? null : finished;
  }
  if (!DERIVED_FROM.includes(plan.status) || plan.statusByHand) return null;
  if (allClosed) return finished;
  return counts.started > 0 && plan.status !== 'inProgress' ? 'inProgress' : null;
};

const countCards = async (write: Write, planId: number): Promise<CardCounts> => {
  const [counts] = await sequelize.query<CardCounts>(
    `SELECT count(*)::int AS "total",
            (count(*) FILTER (WHERE "status" IN (:closed)))::int AS "closed",
            (count(*) FILTER (WHERE "status" = 'done'))::int AS "done",
            (count(*) FILTER (WHERE "status" IN (:started)))::int AS "started"
       FROM "tasks" WHERE "planId" = :planId AND "userId" = :userId`,
    {
      replacements: {
        planId,
        userId: write.userId,
        closed: [...CLOSED_CARD],
        started: [...STARTED_CARD],
      },
      type: QueryTypes.SELECT,
      transaction: write.transaction,
    },
  );
  return counts ?? { total: 0, closed: 0, done: 0, started: 0 };
};

export const PLAN_MOVED_BY = 'the hub, from its cards';

/*
 * Brings the plan up to date with its cards inside the caller's write. Does nothing for a card with
 * no plan. O(1) queries: one row lock, one count, at most one update.
 */
export const syncPlanStatus = async (
  write: Write,
  planId: number | null,
  { reopened }: { reopened: boolean },
): Promise<void> => {
  if (planId === null) return;
  const plan = await BoardPlan.findOne({
    where: { id: planId, userId: write.userId },
    transaction: write.transaction,
    lock: write.transaction.LOCK.UPDATE,
  });
  if (plan === null) return;
  const next = nextPlanStatus(plan, await countCards(write, planId), reopened);
  if (next === null) return;
  const from = plan.status;
  await plan.update(
    { status: next, statusByHand: false, version: plan.version + 1 },
    { transaction: write.transaction },
  );
  write.transaction.afterCommit(() => {
    publishPlan(write.userId, plan);
    tellFinished(write.userId, plan, from, PLAN_MOVED_BY);
  });
};
