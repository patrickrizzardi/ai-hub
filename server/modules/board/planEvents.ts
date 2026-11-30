import type BoardPlan from '../../database/models/BoardPlan';
import type { TaskStatus } from '../../../shared/validation/Board';
import { publishRowUpdated } from '../library/rowUpdated';
import { viewOfPlan } from './views';

/*
 * What happens after a plan changed: its row told to the owner's open clients, and, when it moved
 * into done or cancelled, the onPlanFinished listeners told. Both are called once the write that
 * changed the plan has committed, by plans.ts (an edit), agentPlans.ts, planning/sessions.ts and
 * planStatus.ts (a card move). It imports no write module, so write.ts can reach it.
 */

// Tells the user's clients a plan changed, without its body or record fields.
export const publishPlan = (userId: number, plan: BoardPlan): void => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'boardPlan', row: viewOfPlan(plan) });
};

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
