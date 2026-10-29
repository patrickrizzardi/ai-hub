import * as v from 'valibot';

// A runbook an agent gets through one of its roles and does not want; see AgentRuleExclusion.
export const AgentRunbookExclusionSchema = v.object({
  agentId: v.number(),
  runbookId: v.number(),
  // The owner of both the agent and the runbook; the database rejects a link across users.
  userId: v.number(),
});

export type AgentRunbookExclusionAttributes = v.InferOutput<typeof AgentRunbookExclusionSchema>;
