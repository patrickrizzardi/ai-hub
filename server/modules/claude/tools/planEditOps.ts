import type { BoardPlanPageView } from '../../../../shared/validation/Board';
import type { CancelledPlans } from '../../board/agentPlans';

/*
 * The ops behind edit_plan, archive_plan and read_cancelled_plans (board/agentPlans.ts), part of
 * HubOps (contract.ts), made in sessions/hubPlan.ts.
 */
export interface PlanEditOps {
  // edits any field of a plan the caller leads, or whose leader it leads, but the intent and status
  planEdit: (request: {
    planId: number;
    fields: Record<string, unknown>;
  }) => Promise<BoardPlanPageView>;
  // cancels such a plan, the reason written on it
  planArchive: (request: { planId: number; reason: string }) => Promise<BoardPlanPageView>;
  // the user's cancelled plans in the project filter, newest first
  plansCancelled: (filter: { projectId?: number | 'none' | undefined }) => Promise<CancelledPlans>;
}
