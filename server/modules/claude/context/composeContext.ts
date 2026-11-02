import type { LineContextBlock } from '../../../../shared/validation/ContextBreakdown';
import { alwaysRules } from './alwaysRules';
import { lineContextPieces } from './lineContext';
import type { ContextPiece } from './piece';
import { runbookIndex } from './runbookIndex';

/*
 * Everything the hub injects into an agent's system prompt, after the agent's own definition
 * (which is sent as written inside its own tag and is not a piece here; platformPrompt.ts puts it
 * in front of these).
 *
 * Order, most stable first: runbooks, ALWAYS rules, the org chart line context, then GLOB and
 * RELEVANCE rules in the conversation as they are triggered.
 * The prompt cache only reuses an unchanged prefix, so a piece that changes often belongs after
 * every piece that does not, or each change re-sends everything behind it uncached.
 *
 *   1. runbookIndex (runbookIndex.ts): the agent's runbooks by name and description, no bodies
 *   2. alwaysRules (alwaysRules.ts): the agent's ALWAYS rules, each by name with its full content
 *   3. lineContext (lineContext.ts): the hub's text about the agent's own lines in the org chart,
 *      one piece per block, built when the session starts
 *
 * Each is returned wrapped in one XML tag that names it (runbooks, always-rules, and one per line
 * context block), with markdown inside and no nested tags (wrapPart, platformPrompt.ts).
 *
 * All three are the whole system prompt, and a running session keeps the one it started with (the
 * CLI replays it), so an edit to any of them reaches that session as a note on its next message
 * instead (libraryNote.ts). The two kinds after them are never part of the prompt: they enter the
 * conversation after the stable prefix, once per session each, so sending one never changes the
 * cached prefix these make.
 *
 *   4. GLOB rules (globRules.ts): a PostToolUse hook adds a rule to the conversation the first time
 *      the agent touches a file it matches
 *   5. RELEVANCE rules (relevanceRules.ts): the hub appends a rule to the user's message the first
 *      time a message calls for it, as a model reading the rule's name and description (never its
 *      content) next to the message decides, before the message is sent (sessions/relevance.ts).
 *      Last, because it is the least predictable. A rule that must never be missed is an ALWAYS
 *      rule: the model's pick is a judgement, and can miss.
 *
 * Each kind is one function in its own file, given rows its caller has already loaded in batched
 * queries; a kind with nothing to inject returns null and is left out. composeContext itself
 * returns only the system-prompt kinds; the glob hook is built beside it, in
 * sessions/runOptions.ts, and relevance rules go with the message, in sessions/dispatch.ts.
 *
 * The context breakdown (contextBreakdown.ts) is these same pieces, counted, and the agent's prompt
 * read (buildPromptText) returns their text beside each count, so a kind added here shows up in
 * both by being returned from this function, with its entries, introduction and joins filled in on
 * the piece.
 */

export interface ContextInput {
  runbooks: Parameters<typeof runbookIndex>[0];
  rules: Parameters<typeof alwaysRules>[0];
  // the blocks the agent's lines in the chart give now (lineContext.ts)
  lineContext: Array<LineContextBlock>;
}

export const composeContext = ({
  runbooks,
  rules,
  lineContext,
}: ContextInput): Array<ContextPiece> =>
  [runbookIndex(runbooks), alwaysRules(rules)]
    .filter((piece) => piece !== null)
    .concat(lineContextPieces(lineContext));
