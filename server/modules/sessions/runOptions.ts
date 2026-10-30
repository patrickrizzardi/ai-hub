import type { AgentView } from '../../../shared/validation/Agent';
import type { LineContextBlock } from '../../../shared/validation/ContextBreakdown';
import { composeContext } from '../claude/context/composeContext';
import { globRules } from '../claude/context/globRules';
import { loadContextRows } from '../claude/context/loadContext';
import type { RunOptions } from '../claude/execute';
import type { HubToolSet } from '../claude/tools';
import { recordRuleInjections } from './ruleInjections';

/*
 * What one turn of an agent runs with: the agent's own model, effort, tools and definition, in the
 * project directory the launch resolved, under the session's title, plus what the hub injects
 * after the definition (composeContext, whose org chart blocks are the ones the session started
 * with, never read from the chart again), and the hook that sends its glob-triggered rules when it
 * touches a matching file (globRules). The one place a session's turn is configured. Everything
 * injected is read in one query per kind, as the agent's owner's own rows. Relevance-triggered
 * rules are not part of a turn's options: the hub sends them with the message itself
 * (sessions/relevance.ts). hubTools are the hub's own tools the agent lists (null for none), already bound to
 * the session (dispatch.ts); their names are in agent.tools, so `tools` lets the CLI run them.
 */
export const buildRunOptions = async (
  agent: AgentView,
  cwd: string,
  title: string,
  { hubTools, lineContext }: { hubTools: HubToolSet | null; lineContext: Array<LineContextBlock> },
): Promise<RunOptions> => {
  const { runbooks, rules } = await loadContextRows(agent);
  const hooks = globRules(rules, cwd, recordRuleInjections);
  return {
    model: agent.defaultModel,
    effort: agent.defaultEffort,
    tools: agent.tools,
    cwd,
    title,
    systemPrompt: agent.definition,
    context: composeContext({ runbooks, rules, lineContext }).map((piece) => piece.part),
    ...(hooks === null ? {} : { hooks }),
    ...(hubTools === null ? {} : { hubTools }),
  };
};
