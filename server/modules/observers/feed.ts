import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { storedCte } from '../sessions/transcriptSql';
import { senderOf, typedByOwner, userWords } from '../sessions/transcript';

/*
 * The feed an observer reads: what was said in one watched session since a cursor, as words. Read
 * from the stored main transcript (sessionMessages, claude/sessionStore.ts), narrowed in SQL to the
 * rows after the cursor before any payload is parsed, and to the text and thinking blocks of what
 * is left: a tool call, a tool result and an image never leave the database, so a tool's output
 * cannot bloat the feed. A row's thinking is the model's summary (claude/settings.ts display
 * `summarized`), stored in the assistant entry's content as a `thinking` block.
 *
 * The cursor is a sessionMessages id. A read takes the highest id stored for the session first and
 * reads only up to it, so a row stored between the two never falls behind the cursor unread.
 */

export interface FeedLine {
  // who spoke, as a label the observer reads
  speaker: string;
  // the session that sent a user message, when an agent did (its name is looked up by the caller)
  fromSessionId: string | null;
  text: string;
  thinking: boolean;
}

interface EntryRow {
  id: string;
  type: 'user' | 'assistant' | 'attachment';
  fromSessionId: string | null;
  origin: unknown;
  compact: unknown;
  texts: Array<unknown> | null;
  thinking: Array<unknown> | null;
}

export interface SessionFeed {
  // the highest sessionMessages id read, the next cursor; the old cursor when nothing is new
  lastMessageId: number;
  lines: Array<FeedLine>;
}

const ENTRIES_SQL = `
WITH ${storedCte('"id" > $2 AND "id" <= $3')}
SELECT "id", "type", "fromSessionId", "payload"->'origin' AS "origin",
  "payload"->'isCompactSummary' AS "compact",
  CASE
    WHEN "type" = 'attachment' AND jsonb_typeof("payload"->'attachment'->'prompt') = 'array'
      THEN jsonb_path_query_array("payload"->'attachment'->'prompt', '$[*] ? (@.type == "text").text')
    WHEN "type" = 'attachment' THEN jsonb_build_array("payload"->'attachment'->'prompt')
    WHEN jsonb_typeof("payload"->'message'->'content') = 'string'
      THEN jsonb_build_array("payload"->'message'->'content')
    WHEN jsonb_typeof("payload"->'message'->'content') = 'array'
      THEN jsonb_path_query_array("payload"->'message'->'content', '$[*] ? (@.type == "text").text')
  END AS "texts",
  CASE WHEN "type" = 'assistant' AND jsonb_typeof("payload"->'message'->'content') = 'array'
    THEN jsonb_path_query_array("payload"->'message'->'content', '$[*] ? (@.type == "thinking").thinking')
  END AS "thinking"
FROM "stored"
WHERE "type" IN ('user', 'assistant')
  OR ("type" = 'attachment'
    AND "payload"->'attachment'->>'type' = 'queued_command'
    AND "payload"->'attachment'->>'commandMode' = 'prompt')
ORDER BY "id"`;

const textsOf = (values: Array<unknown> | null): Array<string> =>
  (values ?? []).filter((value): value is string => typeof value === 'string' && value.trim() !== '');

const OWNER = 'Owner';
const HUB = 'Hub';

const linesOf = (row: EntryRow, agentName: string): Array<FeedLine> => {
  if (row.type === 'assistant') {
    return [
      ...textsOf(row.thinking).map((text) => ({
        speaker: agentName,
        fromSessionId: null,
        text,
        thinking: true,
      })),
      ...textsOf(row.texts).map((text) => ({
        speaker: agentName,
        fromSessionId: null,
        text,
        thinking: false,
      })),
    ];
  }
  const words = userWords(row.texts ?? []);
  if (words.text.trim() === '') return [];
  const sender = senderOf(
    row.fromSessionId,
    words.fromHub,
    typedByOwner({ origin: row.origin, isCompactSummary: row.compact }),
  );
  return [
    {
      speaker: sender.kind === 'user' ? OWNER : sender.kind === 'hub' ? HUB : '',
      fromSessionId: sender.kind === 'session' ? sender.sessionId : null,
      text: words.text,
      thinking: false,
    },
  ];
};

// The highest main-transcript row id stored for the session; 0 when none.
export const lastStoredIdOf = async (sessionId: string): Promise<number> => {
  const [row] = await sequelize.query<{ last: string | null }>(
    `SELECT max("id") AS "last" FROM "sessionMessages" WHERE "sessionId" = :sessionId AND "subpath" = ''`,
    { replacements: { sessionId }, type: QueryTypes.SELECT },
  );
  return Number(row?.last ?? 0);
};

/*
 * Where a session's first look starts: at the user message that began its latest turn, so a line
 * drawn onto a tree that is already long shows the last turn and not the whole history. One less
 * than that row's id, as the cursor is the last id seen. The latest hundred user rows are parsed; a
 * row is a message when it has text (a tool result has none). 0 when none has.
 */
export const firstCursorOf = async (sessionId: string): Promise<number> => {
  const [row] = await sequelize.query<{ id: string | null }>(
    `WITH ${storedCte(`"id" IN (SELECT "id" FROM "sessionMessages" WHERE "sessionId" = $1 AND "subpath" = '' AND "type" = 'user' ORDER BY "id" DESC LIMIT 100)`)}
     SELECT max("id") AS "id" FROM "stored"
     WHERE "type" = 'user' AND (
       jsonb_typeof("payload"->'message'->'content') = 'string'
       OR (jsonb_typeof("payload"->'message'->'content') = 'array'
         AND jsonb_path_exists("payload"->'message'->'content', '$[*] ? (@.type == "text")')))`,
    { bind: [sessionId], type: QueryTypes.SELECT },
  );
  return row?.id === null || row?.id === undefined ? 0 : Math.max(0, Number(row.id) - 1);
};

// What was said in the session after `cursor`, with the cursor to carry on from.
export const feedOf = async (
  sessionId: string,
  cursor: number,
  agentName: string,
): Promise<SessionFeed> => {
  const upTo = await lastStoredIdOf(sessionId);
  if (upTo <= cursor) return { lastMessageId: cursor, lines: [] };
  const rows = await sequelize.query<EntryRow>(ENTRIES_SQL, {
    bind: [sessionId, cursor, upTo],
    type: QueryTypes.SELECT,
  });
  return { lastMessageId: upTo, lines: rows.flatMap((row) => linesOf(row, agentName)) };
};
