import * as v from 'valibot';

export const AgentProjectSchema = v.object({
  agentId: v.number(),
  projectId: v.number(),
  // The owner of both the agent and the project; the database rejects a link across users.
  userId: v.number(),
});

export type AgentProjectAttributes = v.InferOutput<typeof AgentProjectSchema>;
