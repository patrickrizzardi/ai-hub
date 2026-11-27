import * as v from 'valibot';

export const AgentMcpServerSchema = v.object({
  agentId: v.number(),
  mcpServerId: v.number(),
  // The owner of both the agent and the server; the database rejects a link across users.
  userId: v.number(),
});

export type AgentMcpServerAttributes = v.InferOutput<typeof AgentMcpServerSchema>;
