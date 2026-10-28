import Agent from '../../database/models/Agent';
import { composeSystemPrompt, hubBlocks } from './platformPrompt';
import type { PromptPart } from './platformPrompt';
import { measureSdkPrefix, measureTokens, measureToolTokens } from './tokenMeter';

/*
 * What an agent's turn is sent before the conversation starts, piece by piece, in the order it is
 * injected, with an exact token count for each. Today that is the CLI's own prefix, the hub's
 * blocks, the agent's definition, the tokens the pieces of the system prompt cost where they join,
 * and the schemas of the agent's tools. Rules and runbooks join this list when they are injected.
 * The conversation itself (user messages, tool results) is not in it: that grows per turn and
 * reaches the UI as `context` events.
 *
 * The definition and tools counts live on the agent row (null until measured, and nulled by the
 * database when the text changes, migration 16). The hub blocks and the CLI prefix live in code
 * and the CLI, so they are measured once per process. The system prompt as a whole is measured on
 * every call, which is what makes the joins exact: it is the whole minus the parts.
 */

export type InjectionKind = 'sdk' | 'hub' | 'agent' | 'joins' | 'tools';

export interface InjectionPiece {
  kind: InjectionKind;
  label: string;
  tokens: number;
}

export interface Injection {
  pieces: Array<InjectionPiece>;
  total: number;
}

// Measured once per process: neither the hub's text nor the CLI's prefix changes while it runs.
// A failed measurement is dropped so the next call retries it.
const once = async <T>(
  cache: Map<string, Promise<T>>,
  key: string,
  measure: () => Promise<T>,
): Promise<T> => {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const pending = measure();
  cache.set(key, pending);
  pending.catch(() => cache.delete(key));
  return pending;
};

const hubCache = new Map<string, Promise<number>>();
const prefixCache = new Map<string, Promise<number>>();

type HubBlock = Extract<PromptPart, { source: 'hub' }>;

const hubBlockTokens = async (block: HubBlock): Promise<number> =>
  once(hubCache, `${block.id}@${block.version}`, async () => {
    const [tokens = 0] = await measureTokens([block.text]);
    return tokens;
  });

const sdkPrefixTokens = async (): Promise<number> =>
  once(prefixCache, 'prefix', measureSdkPrefix);

// Each count is written only where the text is still the text that was measured (see
// tokenCounts.ts), so an edit that lands mid-measurement keeps its null.
const storeAgentCounts = async (
  agent: Agent,
  counts: { definitionTokens: number; toolsTokens: number },
): Promise<void> => {
  const { id, definition, tools } = agent;
  await Agent.update(
    { definitionTokens: counts.definitionTokens },
    { where: { id, definition }, silent: true },
  );
  await Agent.update({ toolsTokens: counts.toolsTokens }, { where: { id, tools }, silent: true });
};

// The agent's two counts, measuring and storing whichever is null.
const agentCounts = async (
  agent: Agent,
): Promise<{ definitionTokens: number; toolsTokens: number }> => {
  const { definitionTokens, toolsTokens } = agent;
  if (definitionTokens !== null && toolsTokens !== null) return { definitionTokens, toolsTokens };

  const [definition = 0, tools] = await Promise.all([
    definitionTokens ?? measureTokens([agent.definition]).then(([n]) => n),
    toolsTokens ?? measureToolTokens(agent.tools),
  ]);
  const counts = { definitionTokens: definition, toolsTokens: tools };
  await storeAgentCounts(agent, counts);
  return counts;
};

/*
 * The injection breakdown for one of the user's agents, or null when the user has no such agent.
 * `total` is the sum of the pieces: the system prompt including the CLI prefix, plus the tool
 * schemas. Measures whatever is not measured yet, so a first call can take several seconds.
 */
export const describeInjection = async (
  agentId: number,
  userId: number,
): Promise<Injection | null> => {
  const agent = await Agent.findOne({ where: { id: agentId, userId } });
  if (agent === null) return null;

  const system = composeSystemPrompt(agent.definition);
  const [counts, prefix, [whole = 0], ...hub] = await Promise.all([
    agentCounts(agent),
    sdkPrefixTokens(),
    measureTokens([system.text]),
    ...hubBlocks.map(hubBlockTokens),
  ]);
  // measureTokens returns the whole without the prefix; the hub counts are likewise
  // a blank definition is not part of the prompt at all (composeSystemPrompt)
  const hasAgentPart = system.parts.some((p) => p.source === 'agent');
  const agentTokens = hasAgentPart ? counts.definitionTokens : 0;
  const joins = whole - hub.reduce((sum, n) => sum + n, 0) - agentTokens;

  const pieces: Array<InjectionPiece> = [
    { kind: 'sdk', label: 'CLI prefix', tokens: prefix },
    ...hubBlocks.map((block, i): InjectionPiece => ({
      kind: 'hub',
      label: `${block.id} v${block.version}`,
      tokens: hub[i] ?? 0,
    })),
    ...(hasAgentPart
      ? [{ kind: 'agent', label: agent.name, tokens: agentTokens } satisfies InjectionPiece]
      : []),
    { kind: 'joins', label: 'between pieces', tokens: joins },
    { kind: 'tools', label: agent.tools.join(', ') || 'no tools', tokens: counts.toolsTokens },
  ];
  return { pieces, total: pieces.reduce((sum, p) => sum + p.tokens, 0) };
};
