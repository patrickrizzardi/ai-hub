import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { storedCte } from '../sessions/transcriptSql';
import { ownerWordsInReminders, TOOL_RESULT_REMINDERS_SQL } from './feedMidTurn';
import { answerTextOf, QUESTION_RESULTS_SQL } from './feedQuestions';
import { senderOf, typedByOwner, userWords } from '../sessions/transcript';

export interface FeedLine {
  speaker: string;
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
  reminders: Array<unknown> | null;
  answers: Array<unknown> | null;
}

export interface SessionFeed {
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
  END AS "thinking",
  ${TOOL_RESULT_REMINDERS_SQL} AS "reminders",
  ${QUESTION_RESULTS_SQL} AS "answers"
FROM "stored"
WHERE "type" IN ('user', 'assistant')
  OR ("type" = 'attachment'
    AND "payload"->'attachment'->>'type' = 'queued_command'
    AND "payload"->'attachment'->>'commandMode' = 'prompt')
ORDER BY "id"`;

const textsOf = (values: Array<unknown> | null): Array<string> =>
  (values ?? []).filter(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  );

const SPEAKERS = { user: 'Owner', hub: 'Hub', session: '' } as const;

const own = (speaker: string, text: string): FeedLine => ({
  speaker,
  fromSessionId: null,
  text,
  thinking: false,
});

const answerLines = (row: EntryRow): Array<FeedLine> =>
  (row.answers ?? []).flatMap((result) => {
    const text = answerTextOf(result);
    return text === null ? [] : [own(SPEAKERS.user, text)];
  });

const linesOf = (row: EntryRow, agentName: string): Array<FeedLine> => {
  if (row.type === 'assistant') {
    return [
      ...textsOf(row.thinking).map((text) => ({ ...own(agentName, text), thinking: true })),
      ...textsOf(row.texts).map((text) => own(agentName, text)),
    ];
  }
  const midTurn = ownerWordsInReminders([...(row.texts ?? []), ...(row.reminders ?? [])]).map(
    (text) => own(SPEAKERS.user, text),
  );
  const toolAnswers = answerLines(row);
  if (midTurn.length > 0 || toolAnswers.length > 0) return [...toolAnswers, ...midTurn];
  const words = userWords(row.texts ?? []);
  if (words.text.trim() === '') return [];
  const sender = senderOf(
    row.fromSessionId,
    words.fromHub,
    typedByOwner({ origin: row.origin, isCompactSummary: row.compact }),
  );
  return [
    {
      speaker: SPEAKERS[sender.kind],
      fromSessionId: sender.kind === 'session' ? sender.sessionId : null,
      text: words.text,
      thinking: false,
    },
  ];
};

export const lastStoredIdOf = async (sessionId: string): Promise<number> => {
  const [row] = await sequelize.query<{ last: string | null }>(
    `SELECT max("id") AS "last" FROM "sessionMessages" WHERE "sessionId" = :sessionId AND "subpath" = ''`,
    { replacements: { sessionId }, type: QueryTypes.SELECT },
  );
  return Number(row?.last ?? 0);
};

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
