import * as v from 'valibot';

export const AgentRuleSchema = v.object({
  agentId: v.number(),
  ruleId: v.number(),
  // The owner of both the agent and the rule; the database rejects a link across users.
  userId: v.number(),
});

export type AgentRuleAttributes = v.InferOutput<typeof AgentRuleSchema>;
