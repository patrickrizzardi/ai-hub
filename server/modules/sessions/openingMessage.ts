/*
 * The message each running turn was started with, kept until the turn ends: the hub's copy of what
 * it handed the CLI, with the session that sent it (null for the owner's or the hub's own). The CLI
 * mirrors a turn's messages into sessionMessages only as the turn ends (claude/sessionStore.ts), so
 * a tool the agent calls during the turn cannot find the message that started it in the store. The
 * planning tools read this copy beside the stored rows (planning/quotes.ts) and judge it by the same
 * rules (transcript.ts typedWords), so there is one answer to who typed a message.
 *
 * Only the message a turn starts with is kept. A message sent into a turn already running is stored
 * as a queued-command entry that no quote check reads, kept or stored, so the two never disagree.
 * The id is the uuid the hub stamped on the message, which the stored row carries as its own: a row
 * that holds it is the same message.
 *
 * A leaf module: process memory like the turns it follows (sessions/turns.ts), forgotten when the
 * turn ends, after the CLI has stored the message.
 */

export interface OpeningMessage {
  // the uuid stamped on the message
  id: string;
  // the message as handed over: one text, or the blocks of a first message that carries others
  blocks: Array<string>;
  // the session that sent it; null for the owner's or the hub's own
  from: string | null;
}

const openings = new Map<string, OpeningMessage>();

export const noteOpening = (sessionId: string, opening: OpeningMessage): void => {
  openings.set(sessionId, opening);
};

// Forgets the session's opening message, unless a later turn has already noted its own.
export const forgetOpening = (sessionId: string, id: string): void => {
  if (openings.get(sessionId)?.id === id) openings.delete(sessionId);
};

export const openingOf = (sessionId: string): OpeningMessage | undefined => openings.get(sessionId);
