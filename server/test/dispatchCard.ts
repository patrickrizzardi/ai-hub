import Agent from '../database/models/Agent';
import Task from '../database/models/Task';
import { briefMessageText } from '../modules/claude/tools/briefFields';

const TEST_BRIEF = {
  intent: { quote: 'the test needs this outcome', source: 'the test, 2026-12-26' },
  facts: [{ claim: 'the test relies on this', source: 'unverified' }],
};

export const TEST_BRIEF_TEXT = `\n\n${briefMessageText({
  intent: TEST_BRIEF.intent,
  facts: TEST_BRIEF.facts,
})}`;

const isNewWork = ({ agentId, sessionId, replacesSessionId }: Record<string, unknown>): boolean =>
  typeof agentId === 'number' && sessionId === undefined && replacesSessionId === undefined;

export const withDispatchCard = async (
  tool: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const { noCard, noBrief, ...given } = input;
  if (tool === 'create_task') {
    return noBrief === true ? given : { kind: 'chore', ...TEST_BRIEF, ...given };
  }
  if (tool !== 'dispatch_agent') return given;
  const rest = noBrief !== true && isNewWork(given) ? { ...TEST_BRIEF, ...given } : given;
  if (noCard === true) return rest;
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
