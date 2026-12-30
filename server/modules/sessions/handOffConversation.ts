import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { TRANSCRIPT_MAX_LIMIT } from '../../../shared/validation/Transcript';
import type { Transcript } from '../../../shared/validation/Transcript';
import { measureTokens } from '../claude';
import { LibraryError } from '../library/errors';
import {
  CARRIED_CONVERSATION_TOKENS,
  DISPATCHER_HANDOFF_HEADER,
  PREDECESSOR_HANDOFF_HEADER,
} from './replacementHandoff';
import { findTranscript } from './transcript';
import { errorText } from '../../../shared/utils/errorText';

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
 * Nothing is summarised: the most messages that measure within CARRIED_CONVERSATION_TOKENS on the
 * exact meter (tokenMeter.ts) are carried whole, and a line counts the rest. A transcript that
 * cannot be read or counted fails the hand-off or replacement before anything is written.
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

const PROBES_PER_ROUND = 7;

interface CarriedLine {
  position: number;
  line: string;
}

const conversationBlock = (
  lineage: Array<LineageEntry>,
  entries: Array<CarriedLine>,
  carriedCount: number,
): string => {
  const kept = entries.slice(entries.length - carriedCount);
  const leftOut = entries.length - carriedCount;
  const parts = lineage.flatMap(({ id }, position) => {
    const lines = kept.filter((entry) => entry.position === position).map(({ line }) => line);
    return lines.length === 0 ? [] : [`Session ${id}:\n\n${lines.join('\n\n')}`];
  });
  const emptyText = leftOut === 0 ? NO_CONVERSATION_TEXT : '';
  const body = parts.length === 0 ? emptyText : parts.join('\n\n');
  return `${CONVERSATION_HEADER}\n${leftOut === 0 ? '' : `${leftOutText(leftOut)}\n`}${body}`;
};

const narrowedCount = async (
  low: number,
  high: number,
  fitting: (candidates: Array<number>) => Promise<Array<boolean>>,
): Promise<number> => {
  const span = high - low;
  if (span <= 1) return low;
  const probeCount = Math.min(PROBES_PER_ROUND, span - 1);
  const probes = Array.from(
    { length: probeCount },
    (_, probe) => low + Math.floor((span * (probe + 1)) / (probeCount + 1)),
  );
  const results = await fitting(probes);
  const newLow = Math.max(low, ...probes.filter((_, probe) => results[probe] === true));
  const newHigh = Math.min(high, ...probes.filter((candidate) => candidate > newLow));
  return narrowedCount(newLow, newHigh, fitting);
};

const largestCountWithinBudget = async (
  total: number,
  fitting: (candidates: Array<number>) => Promise<Array<boolean>>,
): Promise<number> => {
  if (total === 0 || (await fitting([total]))[0] === true) return total;
  return narrowedCount(0, total, fitting);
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
    const entries = conversations.flatMap((lines, position) =>
      lines.map((line) => ({ position, line })),
    );
    const carriedCount = await largestCountWithinBudget(entries.length, async (candidates) => {
      const counts = await measureTokens(
        candidates.map((count) => conversationBlock(lineage, entries, count)),
        userId,
      );
      return counts.map((count) => count <= CARRIED_CONVERSATION_TOKENS);
    });
    return conversationBlock(lineage, entries, carriedCount);
  } catch (error) {
    const why = errorText(error);
    throw new LibraryError(
      `Nothing was changed because the conversation to carry could not be read or counted: ${why}`,
      'conflict',
    );
  }
};
