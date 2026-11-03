import * as v from 'valibot';
import { RoleSummarySchema } from './Role';

/*
 * The agents that get a rule or a runbook, as GET /rules/:id/agents and GET /runbooks/:id/agents
 * return them, so a client shows who uses an item and why without resolving roles itself. An agent
 * is listed when it has the item by hand, or one of its roles brings it in and it has not excluded
 * it (the same test as the agent's own tabs, AgentLibrary.ts). The list is by agent name, ignoring
 * case. `viaRoles` are the agent's roles that bring the item in, by name, empty when the agent has
 * it only by hand; `byHand` stays true when both are the case.
 *
 * The same rule is what `agentCount` on a rule or runbook row counts: the length of this list.
 *
 * A project item (LibraryItem.ts ItemProjectSchema) is never attached, so its list is the agents
 * attached to its project, each with byHand false and no viaRoles: the item reaches their sessions
 * in that project.
 */
export const ItemAgentSchema = v.object({
  id: v.number(),
  name: v.string(),
  byHand: v.boolean(),
  viaRoles: v.array(RoleSummarySchema),
});

export type ItemAgent = v.InferOutput<typeof ItemAgentSchema>;
