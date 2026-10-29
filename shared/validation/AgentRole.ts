import * as v from 'valibot';

export const AgentRoleSchema = v.object({
  agentId: v.number(),
  roleId: v.number(),
  // The owner of both the agent and the role; the database rejects a link across users.
  userId: v.number(),
});

export type AgentRoleAttributes = v.InferOutput<typeof AgentRoleSchema>;
