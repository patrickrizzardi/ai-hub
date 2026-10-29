import type { AgentView } from '../../../../shared/validation/Agent';
import { effectiveRuleIds, effectiveRunbookIds } from '../../library/agentLibrary';
import { findRulesByIds } from '../../library/rules';
import { findRunbooksByIds } from '../../library/runbooks';
import { isRelevanceRule } from './relevanceRules';

/*
 * The runbooks and rules an agent's context is made from: what it has by hand plus what its roles
 * bring in, minus what it excludes (library/agentLibrary.ts), read in one query per kind as the
 * agent's owner's own rows. A turn (sessions/runOptions.ts) and the context breakdown
 * (contextBreakdown.ts) both load through this, so they start from the same rows.
 */
export const loadContextRows = async (
  agent: Pick<
    AgentView,
    'userId' | 'roleIds' | 'runbookIds' | 'ruleIds' | 'excludedRuleIds' | 'excludedRunbookIds'
  >,
): Promise<{
  runbooks: Awaited<ReturnType<typeof findRunbooksByIds>>;
  rules: Awaited<ReturnType<typeof findRulesByIds>>;
}> => {
  const [runbooks, rules] = await Promise.all([
    effectiveRunbookIds(agent).then(async (ids) => findRunbooksByIds(agent.userId, ids)),
    effectiveRuleIds(agent).then(async (ids) => findRulesByIds(agent.userId, ids)),
  ]);
  return { runbooks, rules };
};

// The agent's RELEVANCE rules alone, in one query, as its owner's own rows: what the relevance
// picker is shown for a message (sessions/relevance.ts), without loading the rest of the context.
export const loadRelevanceRules = async (
  agent: Pick<AgentView, 'userId' | 'roleIds' | 'ruleIds' | 'excludedRuleIds'>,
): Promise<Awaited<ReturnType<typeof findRulesByIds>>> =>
  (await findRulesByIds(agent.userId, await effectiveRuleIds(agent))).filter(isRelevanceRule);
