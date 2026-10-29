import type { AgentView } from '../../../../shared/validation/Agent';
import { findRulesByIds } from '../../library/rules';
import { findRunbooksByIds } from '../../library/runbooks';
import { isRelevanceRule } from './relevanceRules';

/*
 * The runbooks and rules an agent's context is made from, read in one query per kind as the
 * agent's owner's own rows. A turn (sessions/runOptions.ts) and the context breakdown
 * (contextBreakdown.ts) both load through this, so they start from the same rows.
 */
export const loadContextRows = async (
  agent: Pick<AgentView, 'userId' | 'runbookIds' | 'ruleIds'>,
): Promise<{
  runbooks: Awaited<ReturnType<typeof findRunbooksByIds>>;
  rules: Awaited<ReturnType<typeof findRulesByIds>>;
}> => {
  const [runbooks, rules] = await Promise.all([
    findRunbooksByIds(agent.userId, agent.runbookIds),
    findRulesByIds(agent.userId, agent.ruleIds),
  ]);
  return { runbooks, rules };
};

// The agent's RELEVANCE rules alone, in one query, as its owner's own rows: what the relevance
// picker is shown for a message (sessions/relevance.ts), without loading the rest of the context.
export const loadRelevanceRules = async (
  agent: Pick<AgentView, 'userId' | 'ruleIds'>,
): Promise<Awaited<ReturnType<typeof findRulesByIds>>> =>
  (await findRulesByIds(agent.userId, agent.ruleIds)).filter(isRelevanceRule);
