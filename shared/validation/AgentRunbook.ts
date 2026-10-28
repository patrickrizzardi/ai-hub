import * as v from 'valibot';

export const AgentRunbookSchema = v.object({
  agentId: v.number(),
  runbookId: v.number(),
  // The owner of both the agent and the runbook; the database rejects a link across users.
  userId: v.number(),
});

export type AgentRunbookAttributes = v.InferOutput<typeof AgentRunbookSchema>;
