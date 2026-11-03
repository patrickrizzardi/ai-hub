import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { QUOTE_CANDIDATES } from '../../../shared/planning/checks';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { openingOf } from '../sessions/openingMessage';
import { typedByOwner, typedWords } from '../sessions/transcript';
import { leadsOf } from './reads';
import type { PlanContext } from './reads';

/*
 * Finding a quote in words the owner or a lead typed: R3's intent and O12's stop rules. Two places
 * hold such words, and both are judged by the one rule of sessions/transcript.ts typedWords (the
 * blocks someone typed, none of them counting from a message that merged several, whose one
 * recorded sender cannot vouch for each):
 *  - the stored messages (sessionMessages), written by the CLI's mirror as a turn ends;
 *  - the message that started the caller's running turn, which the hub holds while it runs
 *    (sessions/openingMessage.ts) because the mirror has not written it yet. A quote from it comes
 *    back with the message's uuid instead of a row id. Once a row holding that uuid is stored the
 *    message is the same one, and the search takes the stored row first, so a message is never
 *    found twice or under two ids.
 * Only a message that opened a turn is read: one sent into a turn already running is stored as a
 * queued-command entry that neither place reads.
 */

export const squeezed = (text: string): string => text.replace(/\s+/g, ' ').trim();

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The quote as a pattern over squeezed text, starting and ending on word boundaries, so "plan the
// work" is not found inside "deplan the workers".
export const quotePattern = (quote: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escaped(squeezed(quote))}(?![\\p{L}\\p{N}])`, 'u');

// The longest run of the quote with nothing JSON escapes in it, which the stored text holds
// verbatim when the quote is there: a cheap filter before each message is read whole.
const filterOf = (quote: string): string =>
  quote
    .split(/[\s"\\]+/)
    .reduce((longest, token) => (token.length > longest.length ? token : longest), '')
    .replace(/[\\%_]/g, (character) => `\\${character}`);

// The text blocks of a stored user message; null when it has no message content.
const messageTexts = (payload: Record<string, unknown>): Array<unknown> | null => {
  const { message } = payload;
  if (typeof message !== 'object' || message === null) return null;
  const { content } = message as Record<string, unknown>;
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return null;
  return content.flatMap((block: unknown) =>
    typeof block === 'object' &&
    block !== null &&
    (block as Record<string, unknown>)['type'] === 'text'
      ? [(block as Record<string, unknown>)['text']]
      : [],
  );
};

interface Judged {
  // the blocks someone typed, squeezed
  blocks: Array<string>;
  // the message merged several, so none of them counts
  merged: boolean;
}

const judged = (texts: Array<unknown>): Judged => {
  const { blocks, merged } = typedWords(texts);
  return { blocks: blocks.map(squeezed), merged };
};

// A stored user message as the sender typed it, or null for an entry that is not a message anyone
// typed (meta entries, side chains) or, when `ownerOnly`, that the owner did not type (task
// notifications, compaction summaries: transcript.ts typedByOwner).
const judgeStored = (payload: Record<string, unknown>, ownerOnly: boolean): Judged | null => {
  if (payload['isMeta'] === true || payload['isSidechain'] === true) return null;
  if (ownerOnly && !typedByOwner(payload)) return null;
  const texts = messageTexts(payload);
  return texts === null ? null : judged(texts);
};

/*
 * A quote found, with the message it was found in: a stored row's id, or the uuid of the message
 * the running turn started with. Or why it was not: `absent` (no such words in a message that
 * counts) or `merged` (the words are only in a message that carried several, which records one
 * sender for all of them).
 */
export type QuoteFound = { messageId: number } | { messageUuid: string };
export type QuoteResult = QuoteFound | { missing: 'absent' | 'merged' };

// Whether the judged message holds the quote: yes, no, or only inside a merged message.
const holds = (message: Judged | null, wanted: RegExp): 'yes' | 'merged' | 'no' => {
  if (message === null || !message.blocks.some((block) => wanted.test(block))) return 'no';
  return message.merged ? 'merged' : 'yes';
};

// The result for a search that found no message that counts.
const missing = (sawMerged: boolean): QuoteResult => ({
  missing: sawMerged ? 'merged' : 'absent',
});

interface StoredRow {
  id: number;
  payload: Record<string, unknown>;
}

// Walks the candidate rows newest first and answers the first that holds the quote; a quote seen
// only in a merged message is remembered for the refusal.
const searchRows = (
  rows: ReadonlyArray<StoredRow>,
  wanted: RegExp,
  ownerOnly: boolean,
): { found: number | null; sawMerged: boolean } => {
  let sawMerged = false;
  for (const row of rows) {
    const verdict = holds(judgeStored(row.payload, ownerOnly), wanted);
    if (verdict === 'yes') return { found: row.id, sawMerged };
    if (verdict === 'merged') sawMerged = true;
  }
  return { found: null, sawMerged };
};

// The opening message of the caller's running turn, when it is one whose words the search reads
// (the owner's, or a lead's), judged like a stored row.
const inFlight = async (
  ctx: Pick<PlanContext, 'userId' | 'agentId' | 'sessionId'>,
  fromOwner: boolean,
): Promise<{ id: string; message: Judged } | null> => {
  const opening = openingOf(ctx.sessionId);
  if (opening === undefined) return null;
  const mine = { id: opening.id, message: judged(opening.blocks) };
  if (fromOwner) {
    // sent by no session: the owner's own words, or the hub's, whose wrapped blocks typedWords drops
    return opening.from === null ? mine : null;
  }
  if (opening.from === null) return null;
  const sender = await Session.findOne({
    attributes: ['agentId'],
    where: { id: opening.from, userId: ctx.userId },
  });
  if (sender?.agentId === null || sender?.agentId === undefined) return null;
  return (await leadsOf(ctx.userId, ctx.agentId)).includes(sender.agentId) ? mine : null;
};

// The stored search's answer, or else the running turn's opening message.
const resolved = async (
  ctx: Pick<PlanContext, 'userId' | 'agentId' | 'sessionId'>,
  stored: { found: number | null; sawMerged: boolean },
  { wanted, fromOwner }: { wanted: RegExp; fromOwner: boolean },
): Promise<QuoteResult> => {
  if (stored.found !== null) return { messageId: stored.found };
  const open = await inFlight(ctx, fromOwner);
  const verdict = holds(open?.message ?? null, wanted);
  if (open !== null && verdict === 'yes') return { messageUuid: open.id };
  return missing(stored.sawMerged || verdict === 'merged');
};

// Finds the newest message the owner typed, in any of the user's sessions or as the caller's
// running turn started, that holds the quote.
export const findOwnerQuote = async (
  ctx: Pick<PlanContext, 'userId' | 'agentId' | 'sessionId'>,
  quote: string,
): Promise<QuoteResult> => {
  const wanted = quotePattern(quote);
  const rows = await sequelize.query<StoredRow>(
    `SELECT m."id", m."payload" FROM "sessionMessages" m
       JOIN "sessions" s ON s."id" = m."sessionId"
      WHERE s."userId" = :userId AND m."type" = 'user' AND m."subpath" = ''
        AND m."fromSessionId" IS NULL AND m."payload"::text LIKE :filter
      ORDER BY m."id" DESC
      LIMIT ${QUOTE_CANDIDATES}`,
    {
      replacements: { userId: ctx.userId, filter: `%${filterOf(quote)}%` },
      type: QueryTypes.SELECT,
    },
  );
  return resolved(ctx, searchRows(rows, wanted, true), { wanted, fromOwner: true });
};

// Finds the newest message in the caller's run, sent into it by a session of one of its leads, that
// holds the quote: stored, or as the caller's running turn started.
export const findLeadQuote = async (
  ctx: Pick<PlanContext, 'userId' | 'agentId' | 'sessionId'>,
  quote: string,
): Promise<QuoteResult> => {
  const wanted = quotePattern(quote);
  const leads = await leadsOf(ctx.userId, ctx.agentId);
  if (leads.length === 0) return missing(false);
  const rows = await sequelize.query<StoredRow>(
    `SELECT m."id", m."payload" FROM "sessionMessages" m
       JOIN "sessions" s ON s."id" = m."fromSessionId"
      WHERE m."sessionId" = :sessionId AND m."type" = 'user' AND m."subpath" = ''
        AND s."userId" = :userId AND s."agentId" IN (:leads)
      ORDER BY m."id" DESC
      LIMIT ${QUOTE_CANDIDATES}`,
    {
      replacements: { sessionId: ctx.sessionId, userId: ctx.userId, leads },
      type: QueryTypes.SELECT,
    },
  );
  return resolved(ctx, searchRows(rows, wanted, false), { wanted, fromOwner: false });
};

// Why a search that found nothing is refused, for the quote's question to say: `wrote` finishes
// "any message ..." (the owner wrote) and `speaker` is who typed it.
export const missingText = (
  result: { missing: 'absent' | 'merged' },
  { wrote, speaker }: { wrote: string; speaker: string },
): string =>
  result.missing === 'merged'
    ? `That quote is only in a message that carried several messages at once (the first message of a turn an interrupt started with earlier messages still undelivered, or a resume started with messages held while the session was paused), which records one sender for all of them, so it cannot count as ${speaker}'s words: ask ${speaker} to send it again as a message of its own`
    : `That quote is not in any message ${wrote} that opened a turn (the message this turn started with counts; one sent while a turn was already running does not): copy ${speaker}'s words exactly (only whitespace may differ)`;

// A quote found, as the fields a stored answer keeps.
export const sourceOf = (found: QuoteFound): { messageId?: number; messageUuid?: string } =>
  'messageId' in found ? { messageId: found.messageId } : { messageUuid: found.messageUuid };

// The id of the user's stored message with this uuid, or null while the CLI has not stored it.
export const storedMessageId = async (
  userId: number,
  uuid: string,
  transaction?: Transaction,
): Promise<number | null> => {
  const rows = await sequelize.query<{ id: number }>(
    `SELECT m."id" FROM "sessionMessages" m JOIN "sessions" s ON s."id" = m."sessionId"
      WHERE s."userId" = :userId AND m."type" = 'user' AND m."subpath" = '' AND m."uuid" = :uuid
      LIMIT 1`,
    {
      replacements: { userId, uuid },
      type: QueryTypes.SELECT,
      ...(transaction ? { transaction } : {}),
    },
  );
  return rows[0]?.id ?? null;
};
