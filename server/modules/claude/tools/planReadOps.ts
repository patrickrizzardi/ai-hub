import type { BoardPlanPageView } from '../../../../shared/validation/Board';

/*
 * The op behind read_plan (board/agentReads.ts readPlanAs), part of HubOps (contract.ts).
 */
export interface PlanReadOps {
  // one plan whole, when it is in a project attached to the caller's agent; any other plan, a
  // missing one and another user's answer Plan not found
  planRead: (id: number) => Promise<BoardPlanPageView>;
}
