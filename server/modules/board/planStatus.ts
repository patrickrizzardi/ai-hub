import { QueryTypes } from 'sequelize';
import BoardPlan from '../../database/models/BoardPlan';
import { sequelize } from '../../database/models';
import type { TaskStatus } from '../../../shared/validation/Board';
import { publishPlanTrees, tellFinished } from './planEvents';
import { STARTED_CARD } from './planRollup';
import type { Write } from './write';

/*
 * A plan's status follows its cards, with nobody touching it. queuePlanSync notes the plan of each
 * card a write changed (write.ts setStatus, a card created on the plan, a card moved onto or off it);
 * settlePlans, the last step of the write's transaction (write.ts inBoardTransaction), brings each
 * noted plan up to date, so the plan and the card change in one transaction.
 *
 * Lock order, one for every card write: cards first (the card the request names, then the cards its
 * side effects touch), plans last, in id order. That is why the plan is not synced where the card
 * changes: a plan lock taken before the side effects' cards would meet a write holding such a card
 * and waiting for the plan. The plan's row is locked FOR NO KEY UPDATE, not FOR UPDATE: a card
 * written onto the plan holds a key share on its row (the foreign key), and two writes each holding
 * one and asking for FOR UPDATE would wait for each other. NO KEY UPDATE does not conflict with a key
 * share. The cards are counted after the lock, so two cards closing at once each see the other closed.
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
 * Notes that the plan's cards changed in this write, for settlePlans. Does nothing for a card with
 * no plan. `reopened` is remembered if any change of the write reopened a card. O(1) time and memory.
 */
export const queuePlanSync = (
  write: Write,
  planId: number | null,
  { reopened }: { reopened: boolean },
): void => {
  if (planId === null) return;
  write.planSyncs.set(planId, reopened || write.planSyncs.get(planId) === true);
};

/*
 * Brings every plan the write noted up to date with its cards, in plan id order, inside the write's
 * transaction. O(p) queries for p noted plans: one row lock, one count, at most one update each.
 */
export const settlePlans = async (write: Write): Promise<void> => {
  const planIds = [...write.planSyncs.keys()].sort((a, b) => a - b);
  const moved: Array<{ plan: BoardPlan; from: TaskStatus }> = [];
  for (const planId of planIds) {
    const result = await syncPlan(write, planId, write.planSyncs.get(planId) === true);
    if (result !== null) moved.push(result);
  }
  write.planSyncs.clear();
  if (planIds.length === 0) return;
  write.transaction.afterCommit(async () => {
    await publishPlanTrees(write.userId, planIds);
    for (const { plan, from } of moved) tellFinished(write.userId, plan, from, PLAN_MOVED_BY);
  });
};

const syncPlan = async (
  write: Write,
  planId: number,
  reopened: boolean,
): Promise<{ plan: BoardPlan; from: TaskStatus } | null> => {
  const plan = await BoardPlan.findOne({
    where: { id: planId, userId: write.userId },
    transaction: write.transaction,
    lock: write.transaction.LOCK.NO_KEY_UPDATE,
  });
  if (plan === null) return null;
  const next = nextPlanStatus(plan, await countCards(write, planId), reopened);
  if (next === null) return null;
  const from = plan.status;
  await plan.update(
    { status: next, statusByHand: false, version: plan.version + 1 },
    { transaction: write.transaction },
  );
  return { plan, from };
};
