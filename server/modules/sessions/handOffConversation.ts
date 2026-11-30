import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { TRANSCRIPT_MAX_LIMIT } from '../../../shared/validation/Transcript';
import type { Transcript } from '../../../shared/validation/Transcript';
import { LibraryError } from '../library/errors';
import { PREDECESSOR_HANDOFF_HEADER } from './replacementHandoff';
import { findTranscript } from './transcript';

/*
 * The conversation a hand-off carries to the successor (handOff.ts): what the owner and the
 * dispatcher said to the sessions of the chain and what those sessions answered, word for word and
 * in order, read from the stored transcripts the way the session view reads them (transcript.ts
 * findTranscript, so the hub's rules, notes and library blocks are already cut off). Text only: tool
 * calls, tool results, thinking and images are left out, and so is every message the hub or a
 * session below the chain sent (a nudge, a dispatched session's report), which is not a statement
 * of the owner's or the dispatcher's.
 *
 * A chain old -> first -> second is read as one conversation per session, oldest first, so the
 * third session gets each one once. Two messages of a session are not conversation and are skipped:
 *  - the first message of a chain's first session when the chain was dispatched, which is the
 *    original brief that the first message holds on its own (replacementHandoff.ts originalBriefText);
 *  - the first message of every later session, which is the hand-off that session received and so
 *    holds the conversation of the sessions before it already.
 *
 * Nothing is cut or summarised. A transcript that cannot be read fails the hand-off with an error
 * saying so, before anything is written; no size limit applies, so none can drop text.
 */

export const CONVERSATION_HEADER =
  'The conversation of the sessions of your chain, word for word, oldest first (the owner’s, the dispatcher’s and the agent’s own messages; tool calls, tool results, thinking, images and messages from the hub or from sessions you dispatched are left out; its words, not the hub’s):';
export const NO_CONVERSATION_TEXT =
  'No conversation was recorded for the sessions of your chain: no message from the owner or the dispatcher and no reply from the agent.';

type Message = Extract<Transcript['messages'][number], { type: 'message' }>;

const SPEAKER = { owner: 'Owner', dispatcher: 'Dispatcher', agent: 'Agent' } as const;

// The session and every session it replaced, oldest first. One recursive query: O(n) time and
// memory in the length of the chain.
const lineageOf = async (userId: number, sessionId: string): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "chain" AS (
       SELECT "id", 0 AS "depth" FROM "sessions" WHERE "id" = :sessionId AND "userId" = :userId
       UNION ALL
       SELECT "earlier"."id", "chain"."depth" + 1
       FROM "sessions" AS "earlier" JOIN "chain" ON "earlier"."replacedBySessionId" = "chain"."id"
       WHERE "earlier"."userId" = :userId
     )
     SELECT "id" FROM "chain" ORDER BY "depth" DESC`,
    { replacements: { sessionId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map(({ id }) => id);
};

// Every message entry of the session's main transcript, in order. One query per
// TRANSCRIPT_MAX_LIMIT entries, each reading the transcript again: O(entries^2 / limit) time.
const messagesOf = async (userId: number, sessionId: string): Promise<Array<Message>> => {
  const messages: Array<Message> = [];
  let after = -1;
  for (;;) {
    // the query values are text, as they arrive on the transcript's GET route
    const page = await findTranscript(userId, sessionId, {
      limit: String(TRANSCRIPT_MAX_LIMIT),
      ...(after < 0 ? {} : { after: String(after) }),
    });
    const [last] = page.messages.slice(-1);
    if (last === undefined) return messages;
    for (const entry of page.messages) if (entry.type === 'message') messages.push(entry);
    after = last.index;
    if (after >= page.total - 1) return messages;
  }
};

// Whether the first user message of a session is not conversation (see the header).
const isFirstMessageCarried = (
  text: string,
  chainStart: boolean,
  chainWasDispatched: boolean,
): boolean => (chainStart ? chainWasDispatched : text.includes(PREDECESSOR_HANDOFF_HEADER));

interface Chain {
  // the dispatcher of the chain's sessions and every session it replaced: the senders whose
  // messages are the dispatcher's
  dispatcherIds: Set<string>;
  // whether the chain's first session was dispatched, so its first message is the original brief
  dispatched: boolean;
}

// The speaker of a message to carry, or null for one that is not conversation.
const speakerOf = (message: Message, dispatcherIds: Set<string>): string | null => {
  if (message.text.trim() === '') return null;
  if (message.role === 'assistant') return SPEAKER.agent;
  if (message.from?.kind === 'user') return SPEAKER.owner;
  if (message.from?.kind === 'session' && dispatcherIds.has(message.from.sessionId)) {
    return SPEAKER.dispatcher;
  }
  return null;
};

const sessionConversation = async (
  userId: number,
  sessionId: string,
  position: number,
  chain: Chain,
): Promise<Array<string>> => {
  const messages = await messagesOf(userId, sessionId);
  const firstUser = messages.find((message) => message.role === 'user');
  const skipped =
    firstUser !== undefined &&
    isFirstMessageCarried(firstUser.text, position === 0, chain.dispatched)
      ? firstUser
      : null;
  return messages.flatMap((message) => {
    if (message === skipped) return [];
    const speaker = speakerOf(message, chain.dispatcherIds);
    return speaker === null ? [] : [`${speaker}:\n${message.text}`];
  });
};

/*
 * The conversation text for the first message of the successor of `old`, in the order of the header.
 * O(total transcript size) time and memory: reads and holds every message of the chain.
 */
export const conversationText = async (
  userId: number,
  old: { id: string; parentSessionId: string | null; originalBrief: string | null },
): Promise<string> => {
  try {
    const [sessionIds, dispatcherIds] = await Promise.all([
      lineageOf(userId, old.id),
      old.parentSessionId === null ? [] : lineageOf(userId, old.parentSessionId),
    ]);
    const chain: Chain = {
      dispatcherIds: new Set(dispatcherIds),
      dispatched: old.originalBrief !== null,
    };
    const conversations = await Promise.all(
      sessionIds.map(async (sessionId, position) =>
        sessionConversation(userId, sessionId, position, chain),
      ),
    );
    const parts = conversations.flatMap((lines, position) =>
      lines.length === 0 ? [] : [`Session ${sessionIds[position]}:\n\n${lines.join('\n\n')}`],
    );
    return `${CONVERSATION_HEADER}\n${parts.length === 0 ? NO_CONVERSATION_TEXT : parts.join('\n\n')}`;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new LibraryError(
      `The hand-off was refused because the conversation to carry could not be read: ${why}`,
      'conflict',
    );
  }
};
