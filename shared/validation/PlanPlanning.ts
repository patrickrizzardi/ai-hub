import * as v from 'valibot';

/*
 * GET /api/v1/plans/:id/planning (server/modules/board/planPlanning.ts): what the guided planning
 * that made a plan recorded, beside the plan's own record (Board.ts). 404 for a plan that is
 * missing or another user's.
 */

// A plan's R5 answer as planning stored it: an explicit none, or the hard-to-undo items with whether
// the owner approved them (the approval card the hub filed is approvalTaskId).
export const PlanHardToUndoSchema = v.union([
  v.object({ none: v.literal(true) }),
  v.object({
    items: v.array(v.object({ what: v.string(), kind: v.string() })),
    approved: v.boolean(),
    approvalTaskId: v.nullable(v.number()),
  }),
]);

export type PlanHardToUndo = v.InferOutput<typeof PlanHardToUndoSchema>;

// What GET /plans/:id/planning answers: the leader (the agent of the latest guided planning session
// that made the plan, its name null once deleted) and the R5 answer; each null when no planning
// session recorded one, as for a plan made by hand.
export const PlanPlanningViewSchema = v.object({
  leader: v.nullable(v.object({ agentId: v.number(), name: v.nullable(v.string()) })),
  hardToUndo: v.nullable(PlanHardToUndoSchema),
});

export type PlanPlanningView = v.InferOutput<typeof PlanPlanningViewSchema>;
