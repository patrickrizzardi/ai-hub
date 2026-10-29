import * as v from 'valibot';

// A rule an agent gets through one of its roles and does not want. The row is the agent's choice
// alone: it stays when the role changes, so re-adding the role does not bring the rule back.
export const AgentRuleExclusionSchema = v.object({
  agentId: v.number(),
  ruleId: v.number(),
  // The owner of both the agent and the rule; the database rejects a link across users.
  userId: v.number(),
});

export type AgentRuleExclusionAttributes = v.InferOutput<typeof AgentRuleExclusionSchema>;
