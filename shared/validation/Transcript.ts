import * as v from 'valibot';

// A whole number in a query string, within min and max.
const queryNumber = (name: string, min: number, max: number): v.GenericSchema<string, number> =>
  v.pipe(
    v.string(),
    v.regex(/^\d+$/, `${name} must be a whole number`),
    v.transform(Number),
    v.safeInteger(`${name} must be a whole number`),
    v.minValue(min, `${name} must be at least ${min}`),
    v.maxValue(max, `${name} must be at most ${max}`),
  );

/*
 * GET /api/v1/sessions/:id/messages?limit=<1..1000, default 200>&after=<index>: what a session's
 * conversation said, in order, for a client that opens the session or reconnects and must reload
 * what it missed (shared/validation/Socket.ts). The user's and the agent's words only: tool calls,
 * tool results, thinking and the CLI's own bookkeeping entries are left out.
 *
 * `index` is a message's place in the whole conversation, counting from 0, and never changes once
 * the message exists (the transcript only grows), so a client that holds messages up to index n
 * asks for `after=n` to get the rest. `total` counts every message of the conversation, so
 * `total - 1` is the last index. A reconnecting client can ask for `after=<last index held>`
 * repeatedly until a response carries no messages.
 */

export const TRANSCRIPT_DEFAULT_LIMIT = 200;
export const TRANSCRIPT_MAX_LIMIT = 1000;

export const TranscriptQuerySchema = v.object({
  // absent means TRANSCRIPT_DEFAULT_LIMIT
  limit: v.optional(queryNumber('limit', 1, TRANSCRIPT_MAX_LIMIT)),
  after: v.optional(queryNumber('after', 0, Number.MAX_SAFE_INTEGER)),
});

export type TranscriptQuery = v.InferOutput<typeof TranscriptQuerySchema>;

export const TranscriptMessageSchema = v.object({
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
  // true when the hub sent this message, not the user: the report of a session the agent
  // dispatched, delivered when the agent was not waiting for it. Its role is still 'user', as the
  // agent received it, and `text` is the report without the hub's wrapping.
  fromHub: v.boolean(),
});

export const TranscriptSchema = v.object({
  messages: v.array(TranscriptMessageSchema),
  total: v.number(),
});

export type TranscriptMessage = v.InferOutput<typeof TranscriptMessageSchema>;
export type Transcript = v.InferOutput<typeof TranscriptSchema>;
