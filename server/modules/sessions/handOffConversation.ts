import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { TRANSCRIPT_MAX_LIMIT } from '../../../shared/validation/Transcript';
import type { Transcript } from '../../../shared/validation/Transcript';
import { LibraryError } from '../library/errors';
import {
  CARRIED_CONVERSATION_TOKENS,
  CHARACTERS_PER_TOKEN,
  DISPATCHER_HANDOFF_HEADER,
  PREDECESSOR_HANDOFF_HEADER,
} from './replacementHandoff';
import { findTranscript } from './transcript';

/*
 * The conversation a hand-off carries to the successor (handOff.ts), or a replacement dispatch to
 * the session that replaces another (childStart.ts): what the owner and the
 * dispatcher said to the sessions of the chain and what those sessions answered, word for word and
 * in order, read from the stored transcripts the way the session view reads them (transcript.ts
 * findTranscript, so the hub's rules, notes and library blocks are already cut off). Text only: tool
 * calls, tool results, thinking and images are left out, and so is every message the hub or a
 * session below the chain sent (a nudge, a dispatched session's report), which is not a statement
 * of the owner's or the dispatcher's.
 *
 * A chain old -> first -> second is read as one conversation per session, oldest first, so the
 * third session gets each one once. A replacement dispatch links the new session to the one it
 * replaces (sessions.replacesSessionId), so that session and its own chain come before it. Two
 * messages of a session are not conversation and are skipped:
 *  - the first message of a chain's first session when the brief the successor is shown is that
 *    session's own, which the first message holds on its own (replacementHandoff.ts
 *    originalBriefText);
 *  - the first message of every later session, which is the hand-off or the replacement handoff that
 *    session received (it carries PREDECESSOR_HANDOFF_HEADER or DISPATCHER_HANDOFF_HEADER) and so
 *    holds the conversation of the sessions before it already.
 *
 * Nothing is summarised: the newest messages within CARRIED_CONVERSATION_TOKENS are carried whole
 * and a line counts those left out. A transcript that cannot be read fails the hand-off or the
 * replacement dispatch with an error saying so, before anything is written.
 */

export const CONVERSATION_HEADER =
  'The conversation of the sessions of your chain, word for word, oldest first (the owner’s, the dispatcher’s and the agent’s own messages; tool calls, tool results, thinking, images and messages from the hub or from sessions you dispatched are left out; its words, not the hub’s):';
export const leftOutText = (count: number): string =>
  `${count} earlier message${count === 1 ? ' was' : 's were'} left out: only the newest ${CARRIED_CONVERSATION_TOKENS.toLocaleString('en-US')} tokens of the conversation are carried.`;
export const NO_CONVERSATION_TEXT =
  'No conversation was recorded for the sessions of your chain: no message from the owner or the dispatcher and no reply from the agent.';

type Message = Extract<Transcript['messages'][number], { type: 'message' }>;

const SPEAKER = { owner: 'Owner', dispatcher: 'Dispatcher', agent: 'Agent' } as const;

// A session of a chain and whether it was started by a replacement dispatch.
interface LineageEntry {
  id: string;
  replacement: boolean;
}

// The session and every session it replaced, by hand-off (replacedBySessionId) or by replacement
// dispatch (replacesSessionId), oldest first. One recursive query: O(n) time and memory in the
// length of the chain.
const lineageOf = async (userId: number, sessionId: string): Promise<Array<LineageEntry>> => {
  const rows = await sequelize.query<{ id: string; replacesSessionId: string | null }>(
    `WITH RECURSIVE "chain" AS (
       SELECT "id", "replacesSessionId", 0 AS "depth" FROM "sessions"
       WHERE "id" = :sessionId AND "userId" = :userId
       UNION ALL
       SELECT "earlier"."id", "earlier"."replacesSessionId", "chain"."depth" + 1
       FROM "sessions" AS "earlier"
       JOIN "chain" ON "earlier"."replacedBySessionId" = "chain"."id"
         OR "earlier"."id" = "chain"."replacesSessionId"
       WHERE "earlier"."userId" = :userId
     )
     SELECT "id", "replacesSessionId" FROM "chain" ORDER BY "depth" DESC`,
    { replacements: { sessionId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map(({ id, replacesSessionId }) => ({ id, replacement: replacesSessionId !== null }));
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

// Whether the first user message of a session is not conversation (see the header). A replacement
// carries the header wherever it stands in the chain, a chain's first session only when it is one
// a dispatch started and whose brief the successor is shown.
const isFirstMessageCarried = (text: string, chainStart: boolean, briefIsShown: boolean): boolean =>
  text.includes(PREDECESSOR_HANDOFF_HEADER) ||
  text.includes(DISPATCHER_HANDOFF_HEADER) ||
  (chainStart && briefIsShown);

interface Chain {
  // the dispatcher of the chain's sessions and every session it replaced: the senders whose
  // messages are the dispatcher's
  dispatcherIds: Set<string>;
  // whether the chain's first session was dispatched and the successor is shown its brief, so its
  // first message is that original brief
  briefIsShown: boolean;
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

const tokensOf = (line: string): number => Math.ceil(line.length / CHARACTERS_PER_TOKEN);

const newestMessagesWithinBudget = (
  tokens: Array<Array<number>>,
  budget: number,
): { keptPerSession: Array<number>; leftOut: number } => {
  const keptPerSession = tokens.map(() => 0);
  let remaining = budget;
  let leftOut = tokens.reduce((total, session) => total + session.length, 0);
  for (let position = tokens.length - 1; position >= 0; position -= 1) {
    const session = tokens[position] ?? [];
    for (let message = session.length - 1; message >= 0; message -= 1) {
      const cost = session[message] ?? 0;
      if (cost > remaining) return { keptPerSession, leftOut };
      remaining -= cost;
      keptPerSession[position] = (keptPerSession[position] ?? 0) + 1;
      leftOut -= 1;
    }
  }
  return { keptPerSession, leftOut };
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
    isFirstMessageCarried(firstUser.text, position === 0, chain.briefIsShown)
      ? firstUser
      : null;
  return messages.flatMap((message) => {
    if (message === skipped) return [];
    const speaker = speakerOf(message, chain.dispatcherIds);
    return speaker === null ? [] : [`${speaker}:\n${message.text}`];
  });
};

/*
 * The conversation text for the first message of the session that takes over from `old`, in the order
 * of the header. `briefIsShown` says whether that message holds the original brief the chain was
 * dispatched with (a hand-off's does; a replacement dispatch's holds the new brief instead, so the
 * chain's own first message stays conversation). O(total transcript size) time and memory: reads and
 * holds every message of the chain.
 */
export const conversationText = async (
  userId: number,
  old: { id: string; parentSessionId: string | null },
  { briefIsShown }: { briefIsShown: boolean },
): Promise<string> => {
  try {
    const [lineage, dispatcherLineage] = await Promise.all([
      lineageOf(userId, old.id),
      old.parentSessionId === null ? [] : lineageOf(userId, old.parentSessionId),
    ]);
    // a replacement in the chain starts a new brief, so the first session's first message is not it
    const chain: Chain = {
      dispatcherIds: new Set(dispatcherLineage.map(({ id }) => id)),
      briefIsShown: briefIsShown && !lineage.some(({ replacement }) => replacement),
    };
    const conversations = await Promise.all(
      lineage.map(async ({ id }, position) => sessionConversation(userId, id, position, chain)),
    );
    const carried = newestMessagesWithinBudget(
      conversations.map((lines) => lines.map(tokensOf)),
      CARRIED_CONVERSATION_TOKENS,
    );
    const parts = conversations.flatMap((lines, position) => {
      const kept = lines.slice(lines.length - (carried.keptPerSession[position] ?? 0));
      return kept.length === 0 ? [] : [`Session ${lineage[position]?.id}:\n\n${kept.join('\n\n')}`];
    });
    const emptyText = carried.leftOut === 0 ? NO_CONVERSATION_TEXT : '';
    const body = parts.length === 0 ? emptyText : parts.join('\n\n');
    const leftOut = carried.leftOut === 0 ? '' : `${leftOutText(carried.leftOut)}\n`;
    return `${CONVERSATION_HEADER}\n${leftOut}${body}`;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new LibraryError(
      `Nothing was changed because the conversation to carry could not be read: ${why}`,
      'conflict',
    );
  }
};
