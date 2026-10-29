import type { AgentView } from '../../../shared/validation/Agent';
import { composeContext } from '../claude/context/composeContext';
import { globRules } from '../claude/context/globRules';
import { loadContextRows } from '../claude/context/loadContext';
import { relevanceRules } from '../claude/context/relevanceRules';
import type { RunOptions } from '../claude/execute';
import { loadRuleVectors } from '../library/ruleEmbeddings';
import { transformersEmbedder } from '../relevance/embedder';
import { recordRuleInjections } from './ruleInjections';

/*
 * What one turn of an agent runs with: the agent's own model, effort, tools and definition, in the
 * project directory the launch resolved, under the session's title, plus what the hub injects
 * after the definition (composeContext), and the hooks that send its other rules per turn: the
 * glob-triggered ones when it touches a matching file (globRules) and the relevance-triggered ones
 * when a user message calls for them (relevanceRules). The one place a session's turn is
 * configured. Everything injected is read in one query per kind, as the agent's owner's own rows.
 */
export const buildRunOptions = async (
  agent: AgentView,
  cwd: string,
  title: string,
): Promise<RunOptions> => {
  const { runbooks, rules } = await loadContextRows(agent);
  // the two kinds hook different events (PostToolUse, UserPromptSubmit), so they never collide
  const hooks = {
    ...globRules(rules, cwd, recordRuleInjections),
    ...relevanceRules(rules, {
      embedder: transformersEmbedder,
      loadVectors: loadRuleVectors,
      record: recordRuleInjections,
    }),
  };
  return {
    model: agent.defaultModel,
    effort: agent.defaultEffort,
    tools: agent.tools,
    cwd,
    title,
    systemPrompt: agent.definition,
    context: composeContext({ runbooks, rules }).map((piece) => piece.part),
    ...(Object.keys(hooks).length === 0 ? {} : { hooks }),
  };
};
