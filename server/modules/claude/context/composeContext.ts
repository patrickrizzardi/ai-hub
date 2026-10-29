import { alwaysRules } from './alwaysRules';
import type { ContextPiece } from './piece';
import { runbookIndex } from './runbookIndex';

/*
 * Everything the hub injects into an agent's system prompt, after the agent's own definition
 * (which is sent as written and is not a piece here; platformPrompt.ts puts it in front of these).
 *
 * Order, most stable first: runbooks, ALWAYS rules, GLOB rules per turn, RELEVANCE rules per turn.
 * The prompt cache only reuses an unchanged prefix, so a piece that changes often belongs after
 * every piece that does not, or each change re-sends everything behind it uncached.
 *
 *   1. runbookIndex (runbookIndex.ts): the agent's runbooks by name and description, no bodies
 *   2. alwaysRules (alwaysRules.ts): the agent's ALWAYS rules, each by name with its full content
 *
 * Both are fixed for the whole session, and they are the whole system prompt. The two kinds after
 * them are never part of it: they are sent per turn, as hooks, after the stable prefix, so sending
 * one never changes the cached prefix these two make.
 *
 *   3. GLOB rules (globRules.ts): a PostToolUse hook adds a rule to the conversation the first time
 *      the agent touches a file it matches
 *   4. RELEVANCE rules (relevanceRules.ts): a UserPromptSubmit hook adds a rule to the conversation
 *      the first time a user message is relevant to it, matched mechanically by embedding the
 *      message (relevance/findRelevantRules.ts). Last, because it is the least predictable. A rule
 *      that must never be missed is an ALWAYS rule: a relevance match is a ranking, and can miss.
 *
 * Each kind is one function in its own file, given rows its caller has already loaded in batched
 * queries; a kind with nothing to inject returns null and is left out. composeContext itself
 * returns only the two system-prompt kinds; the per-turn hooks are built beside it, in
 * sessions/runOptions.ts.
 *
 * The context breakdown (contextBreakdown.ts) is these same pieces without their text, so a kind
 * added here shows up in the agent's breakdown by being returned from this function, with its
 * entries, introduction and joins filled in on the piece.
 */

export interface ContextInput {
  runbooks: Parameters<typeof runbookIndex>[0];
  rules: Parameters<typeof alwaysRules>[0];
}

export const composeContext = ({ runbooks, rules }: ContextInput): Array<ContextPiece> =>
  [runbookIndex(runbooks), alwaysRules(rules)].filter((piece) => piece !== null);
