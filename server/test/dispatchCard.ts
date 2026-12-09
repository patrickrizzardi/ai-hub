import Agent from '../database/models/Agent';
import Task from '../database/models/Task';

export const withDispatchCard = async (
  tool: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const { noCard, ...rest } = input;
  if (tool !== 'dispatch_agent' || noCard === true) return rest;
  const { agentId, taskId, sessionId } = rest;
  if (typeof agentId !== 'number' || taskId !== undefined || sessionId !== undefined) return rest;
  const agent = await Agent.findOne({ attributes: ['userId'], where: { id: agentId } });
  if (agent === null) return rest;
  const card = await Task.create({
    userId: agent.userId,
    title: `test card for agent ${agentId}`,
    assignedAgentId: agentId,
  });
  return { ...rest, taskId: card.id };
};
