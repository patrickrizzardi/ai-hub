import { Op } from 'sequelize';
import BoardPlan from '../../database/models/BoardPlan';
import type { TaskStatus } from '../../../shared/validation/Board';
import { publishRow } from '../library/rowUpdated';
import { loadRollups, plansWithAncestors, rollupOf } from './planRollup';
import { viewOfPlan } from './views';

/*
 * What happens after a plan changed: its row told to the owner's open clients, and, when it moved
 * into done or cancelled, the onPlanFinished listeners told. Both are called once the write that
 * changed the plan has committed, by plans.ts (an edit), agentPlans.ts, planning/sessions.ts and
 * planStatus.ts (a card move). It imports no write module, so write.ts can reach it.
 */

export const publishPlans = async (
  userId: number,
  plans: ReadonlyArray<BoardPlan>,
): Promise<void> => {
  if (plans.length === 0) return;
  try {
    const rollups = await loadRollups(userId);
    for (const plan of plans) {
      publishRow(userId, 'boardPlan', viewOfPlan(plan, rollupOf(rollups, plan.id)));
    }
  } catch (error) {
    console.error(`Publishing plans ${plans.map((plan) => plan.id).join(', ')} failed`, error);
  }
};

export const publishPlanTrees = async (
  userId: number,
  planIds: ReadonlyArray<number>,
): Promise<void> => {
  try {
    const ids = await plansWithAncestors(userId, planIds);
    await publishPlans(
      userId,
      await BoardPlan.findAll({ where: { userId, id: { [Op.in]: ids } } }),
    );
  } catch (error) {
    console.error(`Publishing plans ${planIds.join(', ')} and their parents failed`, error);
  }
};

export const publishPlan = async (userId: number, plan: BoardPlan): Promise<void> =>
  publishPlans(userId, [plan]);

// A plan an edit moved into done or cancelled, told once the edit has committed, with who moved it
// in the words a message says it ("the user", or "agent Lead #12" for archive_plan).
export interface FinishedPlan {
  id: number;
  title: string;
  status: TaskStatus;
  by: string;
}

type PlanFinishedListener = (userId: number, plan: FinishedPlan) => void;

const planFinishedListeners = new Set<PlanFinishedListener>();

// sessions/boardWake.ts wakes the sessions watching the plan; a listener's failure fails no edit.
export const onPlanFinished = (listener: PlanFinishedListener): void => {
  planFinishedListeners.add(listener);
};

const FINISHED: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];

export const tellFinished = (
  userId: number,
  plan: BoardPlan,
  from: TaskStatus,
  by = 'the user',
): void => {
  if (!FINISHED.includes(plan.status) || FINISHED.includes(from)) return;
  for (const listener of planFinishedListeners) {
    try {
      listener(userId, { id: plan.id, title: plan.title, status: plan.status, by });
    } catch (error) {
      console.error(`A plan listener failed for user ${userId}`, error);
    }
  }
};
