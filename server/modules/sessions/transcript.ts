import * as v from 'valibot';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import {
  TRANSCRIPT_DEFAULT_LIMIT,
  TranscriptQuerySchema,
} from '../../../shared/validation/Transcript';
import type { Transcript } from '../../../shared/validation/Transcript';
import { withoutRules } from '../claude/context/relevanceRules';
import { withoutHubMessage } from './hubMessage';
import { withoutInterruptNote } from './interruptNote';
import { ownedSession } from './sessions';

/*
 * What a session's conversation said, read from the transcript the SDK mirrors into sessionMessages
 * (claude/sessionStore.ts): the main transcript only, in the order the CLI wrote it. The entries
 * that carry words are
 *  - `user`, whose message content is the user's text (a string) or blocks (a tool result, which
 *    has no text and is skipped; a text block is taken);
 *  - `assistant`, one entry per content block of an answer: its text blocks are taken, and a
 *    tool call or thinking block has none;
 *  - `attachment` of type `queued_command` and mode `prompt`: a message the user sent while the
 *    turn was running, which the CLI folded in at a tool boundary (midTurn). The `queue-operation`
 *    entries around it are the same message again and are left out.
 * Everything else (titles, attachments of the CLI's own, prompt snapshots) is bookkeeping. A `user`
 * entry whose whole text is one of the CLI's interruption markers, `[Request interrupted by user]`
 * or `[Request interrupted by user for tool use]`, is left out too.
 *
 * The rows are narrowed in SQL, down to the strings that matter, because a transcript's payloads
 * hold the tool schemas, tool results and whole system prompt, none of which a client wants and
 * which can be megabytes. The payload is stored as `json`, the text as the CLI wrote it (migration
 * 32), which has no path or containment operators, so each row the query reads is parsed into
 * `jsonb` once, in the `stored` subquery; its `OFFSET 0` keeps Postgres from folding the subquery
 * into the outer query, which would parse the payload again at every place it is read (measured on
 * a 4,000-entry transcript: 175 ms with it, the same as the jsonb column took, and 400 ms without).
 * The `index` is the message's place among the entries that carry words, counted in SQL too, so a
 * page is the rows after an index with no scan in the application. Entries are only ever appended,
 * so an index never moves.
 *
 * A user's text is cut off at the rules block the hub appended for the agent (withoutRules), and the
 * hub's interrupt note in front of it is left out (withoutInterruptNote). The message an interrupt
 * starts a turn with is one entry of several text blocks (the note, the messages carried over, the
 * new one), each with its own rules block, so the clean-up is done per block. A message the hub
 * itself sent the agent (the report of a session it dispatched, hubMessage.ts) is flagged `fromHub`
 * and shown without its wrapping, so it is never taken for the user's words.
 */

const SQL = `
WITH "entries" AS (
  SELECT "id", "createdAt", "payload"->>'timestamp' AS "timestamp",
    CASE WHEN "type" = 'attachment' THEN 'user' ELSE "type" END AS "role",
    ("type" = 'attachment') AS "midTurn",
    CASE
      WHEN "type" = 'attachment' THEN jsonb_build_array("payload"->'attachment'->'prompt')
      WHEN jsonb_typeof("payload"->'message'->'content') = 'string'
        THEN jsonb_build_array("payload"->'message'->'content')
      ELSE jsonb_path_query_array("payload"->'message'->'content', '$[*] ? (@.type == "text").text')
    END AS "texts"
  FROM (
    SELECT "id", "createdAt", "type", "payload"::jsonb AS "payload"
    FROM "sessionMessages"
    WHERE "sessionId" = $1 AND "subpath" = '' AND "type" IN ('user', 'assistant', 'attachment')
    OFFSET 0
  ) AS "stored"
  WHERE ("type" IN ('user', 'assistant')
         OR ("type" = 'attachment'
             AND "payload"->'attachment'->>'type' = 'queued_command'
             AND "payload"->'attachment'->>'commandMode' = 'prompt'))
    AND NOT COALESCE("type" = 'user' AND (
      CASE jsonb_typeof("payload"->'message'->'content')
        WHEN 'string' THEN "payload"->'message'->'content' #>> '{}'
        WHEN 'array' THEN CASE
          WHEN jsonb_array_length("payload"->'message'->'content') = 1
            AND "payload"->'message'->'content'->0->>'type' = 'text'
          THEN "payload"->'message'->'content'->0->>'text'
        END
      END
    ) IN ('[Request interrupted by user]', '[Request interrupted by user for tool use]'), false)
    AND "payload"->'isMeta' IS DISTINCT FROM 'true'::jsonb
    AND "payload"->'isSidechain' IS DISTINCT FROM 'true'::jsonb
), "words" AS (
  SELECT *, row_number() OVER (ORDER BY "id") - 1 AS "index"
  FROM "entries"
  WHERE EXISTS (
    SELECT 1 FROM jsonb_array_elements("texts") AS "t"
    WHERE jsonb_typeof("t") = 'string' AND trim("t" #>> '{}') <> ''
  )
), "page" AS (
  SELECT * FROM "words" WHERE "index" > $2 ORDER BY "index" LIMIT $3
)
SELECT "counted"."total", "page"."index", "page"."role", "page"."midTurn", "page"."texts",
  COALESCE("page"."timestamp",
    to_char("page"."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS "timestamp"
FROM (SELECT count(*) AS "total" FROM "words") AS "counted"
LEFT JOIN "page" ON true
ORDER BY "page"."index"`;

interface Row {
  total: number;
  index: number | null;
  role: 'user' | 'assistant' | null;
  midTurn: boolean | null;
  texts: Array<unknown> | null;
  timestamp: string | null;
}

// The string elements of a text list: a block that is not text has none.
const strings = (texts: Array<unknown>): Array<string> =>
  texts.filter((text): text is string => typeof text === 'string');

interface Words {
  text: string;
  rulesAdded: boolean;
  interrupted: boolean;
  fromHub: boolean;
}

// A user message's own words: no hub note, and each block without the rules appended to it; a hub
// message is one block, its text without the wrapping.
const userWords = (texts: Array<unknown>): Words => {
  const blocks = strings(texts);
  const [only] = blocks;
  if (blocks.length === 1 && only !== undefined) {
    const hub = withoutHubMessage(only);
    if (hub.fromHub) {
      return { text: hub.text, rulesAdded: false, interrupted: false, fromHub: true };
    }
  }
  const { texts: own, interrupted } = withoutInterruptNote(blocks);
  const cleaned = own.map(withoutRules);
  return {
    text: cleaned.map((block) => block.text).join('\n\n'),
    rulesAdded: cleaned.some((block) => block.rulesAdded),
    interrupted,
    fromHub: false,
  };
};

// The user's own session, or notFound; invalid paging input then throws ValiError (400).
export const findTranscript = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<Transcript> => {
  const session = await ownedSession(userId, sessionId);
  const { limit = TRANSCRIPT_DEFAULT_LIMIT, after } = v.parse(TranscriptQuerySchema, input);
  const rows = await sequelize.query<Row>(SQL, {
    bind: [session.id, after ?? -1, limit],
    type: QueryTypes.SELECT,
  });
  const messages: Transcript['messages'] = [];
  for (const row of rows) {
    if (row.index === null || row.role === null || row.texts === null) continue;
    const { text, rulesAdded, interrupted, fromHub }: Words =
      row.role === 'user'
        ? userWords(row.texts)
        : {
            text: strings(row.texts).join('\n\n'),
            rulesAdded: false,
            interrupted: false,
            fromHub: false,
          };
    messages.push({
      index: row.index,
      role: row.role,
      text,
      timestamp: row.timestamp ?? '',
      midTurn: row.midTurn === true,
      rulesAdded,
      interrupted,
      fromHub,
    });
  }
  return { messages, total: rows[0]?.total ?? 0 };
};
