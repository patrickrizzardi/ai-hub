import type { NoteAttributes } from '../../../../shared/validation/Note';
import type { LineContextBlock } from '../../../../shared/validation/ContextBreakdown';
import { alwaysRules } from './alwaysRules';
import { lineContextPieces } from './lineContext';
import { noteIndex } from './noteIndex';
import type { ContextPiece } from './piece';
import { runbookIndex } from './runbookIndex';

/*
 * Everything the hub injects into an agent's system prompt, after the agent's own definition
 * (which is sent as written inside its own tag and is not a piece here; platformPrompt.ts puts it
 * in front of these).
 *
 * Order, most stable first: runbooks, ALWAYS rules, the org chart line context, always-on notes, then GLOB and
 * RELEVANCE rules in the conversation as they are triggered.
 * The prompt cache only reuses an unchanged prefix, so a piece that changes often belongs after
 * every piece that does not, or each change re-sends everything behind it uncached.
 *
 *   1. runbookIndex (runbookIndex.ts): the agent's runbooks by name and description, no bodies
 *   2. alwaysRules (alwaysRules.ts): the agent's ALWAYS rules, each by name with its full content
 *   3. lineContext (lineContext.ts): the hub's text about the agent's own lines in the org chart,
 *      one piece per block, built when the session starts
 *   4. noteIndex (noteIndex.ts): the agent's always-on notes in its audience by title and when to
 *      read them, no bodies: private ones in `notes`, shared ones in `shared_notes`. Last of the
 *      prompt, because a note is the part an agent changes most often
 *
 * Each is returned wrapped in one XML tag that names it (runbooks, always-rules, one per line
 * context block, notes and shared_notes), with markdown inside and no nested tags (wrapPart, platformPrompt.ts).
 *
 * All four are the whole system prompt, and a running session keeps the one it started with (the
 * CLI replays it), so an edit to any of them reaches that session as a note on its next message
 * instead (libraryNote.ts). The two kinds after them are never part of the prompt: they enter the
 * conversation after the stable prefix, once per session each, so sending one never changes the
 * cached prefix these make.
 *
 *   5. GLOB rules (globRules.ts): a PostToolUse hook adds a rule to the conversation the first time
 *      the agent touches a file it matches
 *   6. RELEVANCE rules (relevanceRules.ts): the hub appends a rule to the user's message the first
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
  // the agent's ALWAYS notes in its session's audience (notes/audience.ts); other triggers are ignored
  notes: Array<NoteAttributes>;
}

export const composeContext = ({
  runbooks,
  rules,
  lineContext,
  notes,
}: ContextInput): Array<ContextPiece> =>
  [runbookIndex(runbooks), alwaysRules(rules)]
    .filter((piece) => piece !== null)
    .concat(lineContextPieces(lineContext), noteIndex(notes));
