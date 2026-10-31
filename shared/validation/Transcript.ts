import * as v from 'valibot';
import { queryNumber } from './queryNumber';
import { ToolResultSchema, ToolUseSchema } from './ToolEvent';

/*
 * GET /api/v1/sessions/:id/messages?limit=<1..1000, default 200>&after=<index>: what a session's
 * conversation said and did, in order, for a client that opens the session or reconnects and must
 * reload what it missed (shared/validation/Socket.ts). Each entry is one of, by `type`:
 *  - message     the user's or the agent's words;
 *  - toolUse     a tool call of the main conversation, the same fields and values as the live
 *                toolUse event (ToolEvent.ts);
 *  - toolResult  its answer, the same as the live toolResult event.
 * Thinking, notices, the turn's time, tokens and cost, and the CLI's own bookkeeping entries are
 * left out: those reach a client live only.
 *
 * `index` is an entry's place in the whole conversation, every type counted, from 0, and never
 * changes once the entry exists (the transcript only grows), so a client that holds entries up to
 * index n asks for `after=n` to get the rest. `total` counts every entry of the conversation, so
 * `total - 1` is the last index. A reconnecting client can ask for `after=<last index held>`
 * repeatedly until a response carries no entries. A toolResult can come on a later page than its
 * toolUse; they share an `id`.
 */

export const TRANSCRIPT_DEFAULT_LIMIT = 200;
export const TRANSCRIPT_MAX_LIMIT = 1000;

export const TranscriptQuerySchema = v.object({
  // absent means TRANSCRIPT_DEFAULT_LIMIT
  limit: v.optional(queryNumber('limit', 1, TRANSCRIPT_MAX_LIMIT)),
  after: v.optional(queryNumber('after', 0, Number.MAX_SAFE_INTEGER)),
});

export type TranscriptQuery = v.InferOutput<typeof TranscriptQuerySchema>;

/*
 * Who sent a user message. `user`: the owner typed it. `hub`: the hub wrote it itself (a nudge, or a
 * hub message whose sender was not recorded: one stored before senders were). `session`: another
 * session sent it, `sessionId` being that sender: a dispatcher's dispatch, addendum or approval, a
 * consult question, a question asked up the line, or a dispatched session's report sent up as a
 * wake-up.
 */
export const SenderSchema = v.variant('kind', [
  v.object({ kind: v.literal('user') }),
  v.object({ kind: v.literal('hub') }),
  v.object({ kind: v.literal('session'), sessionId: v.string() }),
]);

export const TranscriptMessageSchema = v.object({
  type: v.literal('message'),
  index: v.number(),
  role: v.picklist(['user', 'assistant']),
  // A user's message is what they wrote: the rules block the hub appends to it for the agent
  // (sessions/relevance.ts) is cut off. An assistant's is the text of one answer block.
  text: v.string(),
  // ISO timestamp of when the CLI wrote the message
  timestamp: v.string(),
  // true for a user message that went into a turn already running, not one that started a turn
  midTurn: v.boolean(),
  // true when the hub appended relevance rules to this user message and `text` is without them.
  // Which rules is not recorded per message, so the names are not returned: the live
  // `rulesInjected` event carries them.
  rulesAdded: v.boolean(),
  // true when this message stopped the agent's running turn (sent with `interrupt`). The hub's
  // note telling the agent so is cut off `text`. Messages the stopped turn had not delivered were
  // sent with it in the same message, so `text` then holds them first, in order, a blank line
  // between each.
  interrupted: v.boolean(),
  // true when the message is one the hub wrapped as its own, not the user's: the report of a
  // session the agent dispatched (delivered when the agent was not waiting for it), a question
  // asked up the line, a nudge. Its role is still 'user', as the agent received it, and `text` is
  // the message without the hub's wrapping. `from` says who sent it.
  fromHub: v.boolean(),
  // on a user message only: who sent it. A dispatched session's report is `session` (its sender)
  // and also fromHub, since the hub wrapped it
  from: v.optional(SenderSchema),
});

export const TranscriptToolUseSchema = v.object({ ...ToolUseSchema.entries, index: v.number() });
export const TranscriptToolResultSchema = v.object({
  ...ToolResultSchema.entries,
  index: v.number(),
});

export const TranscriptEntrySchema = v.variant('type', [
  TranscriptMessageSchema,
  TranscriptToolUseSchema,
  TranscriptToolResultSchema,
]);

export const TranscriptSchema = v.object({
  messages: v.array(TranscriptEntrySchema),
  total: v.number(),
});

export type Sender = v.InferOutput<typeof SenderSchema>;
export type TranscriptMessage = v.InferOutput<typeof TranscriptMessageSchema>;
export type TranscriptToolUse = v.InferOutput<typeof TranscriptToolUseSchema>;
export type TranscriptToolResult = v.InferOutput<typeof TranscriptToolResultSchema>;
export type TranscriptEntry = v.InferOutput<typeof TranscriptEntrySchema>;
export type Transcript = v.InferOutput<typeof TranscriptSchema>;
