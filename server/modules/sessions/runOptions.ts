import type { AgentView } from '../../../shared/validation/Agent';
import type { RunOptions } from '../claude/execute';

/*
 * What one turn of an agent runs with: the agent's own model, effort, tools and definition, in the
 * project directory the launch resolved. The one place a session's turn is configured, so the
 * agent's rules and runbooks join the system prompt here once they are injected.
 */
export const buildRunOptions = (agent: AgentView, cwd: string): RunOptions => ({
  model: agent.defaultModel,
  effort: agent.defaultEffort,
  tools: agent.tools,
  cwd,
  systemPrompt: agent.definition,
});
