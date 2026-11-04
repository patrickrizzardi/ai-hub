// cspell:words ORDINALITY
import * as v from 'valibot';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import {
  TRANSCRIPT_DEFAULT_LIMIT,
  TranscriptQuerySchema,
} from '../../../shared/validation/Transcript';
import type { Sender, Transcript } from '../../../shared/validation/Transcript';
import {
  outputMaxFor,
  REPLY_OUTPUT_MAX,
  REPLY_TOOLS,
  TOOL_OUTPUT_MAX,
} from '../../../shared/validation/ToolEvent';
import { withoutLibraryNote } from '../claude/context/libraryNote';
import { withoutRules } from '../claude/context/relevanceRules';
import {
  CHILD_SESSION_META,
  DISPATCH_TOOL,
  durationBetween,
  LABEL_FIELD_MAX,
  LABEL_FIELDS,
  toolLabel,
} from '../claude/toolEvents';
import type { Redactor } from '../secrets/redact';
import { loadRedactor } from '../secrets/userRedactor';
import { afterHubBlock, withoutHubMessage } from './hubMessage';
import { withoutInterruptNote } from './interruptNote';
import { ownedSession } from './sessions';

/*
 * What a session's conversation said and did, read from the transcript the SDK mirrors into sessionMessages
 * (claude/sessionStore.ts): the main transcript only, in the order the CLI wrote it. The entries
 * that carry words are
 *  - `user`, whose message content is the user's text (a string) or blocks (a tool result, which
 *    has no text and is skipped; a text block is taken);
 *  - `assistant`, one entry per content block of an answer: its text blocks are taken, and a
 *    tool call or thinking block has none (redacted thinking, which has no text, is left out);
 *  - `attachment` of type `queued_command` and mode `prompt`: a message the user sent while the
 *    turn was running, which the CLI folded in at a tool boundary (midTurn). The `queue-operation`
 *    entries around it are the same message again and are left out.
 * Everything else (titles, attachments of the CLI's own, prompt snapshots) is bookkeeping. A `user`
 * entry whose whole text is one of the CLI's interruption markers, `[Request interrupted by user]`
 * or `[Request interrupted by user for tool use]`, is left out too.
 *
 * Tool calls and their results come from the same rows: each tool_use block of an `assistant` entry
 * is a toolUse, each tool_result block of a `user` entry a toolResult, made into the fields the live
 * events carry by the same code (claude/toolEvents.ts): the label from the call's input and the
 * entry's working directory, the duration from the call's entry time to the result's, the child
 * session from the dispatch result's `mcpMeta`. Each thinking block of an `assistant` entry with
 * text is a thinking entry, its text whole: the live thinking event is not cut, the CLI stores
 * thinking as the model's summary (claude/settings.ts, display `summarized`; the longest seen is
 * about 10k characters), and a reload that showed less than the live view would lose the thing it
 * is read for. Within one entry its words come before its thinking and tool blocks, and those keep
 * their order; the CLI writes one block per entry, so this ordering rarely applies.
 *
 * The rows are narrowed in SQL, down to the strings that matter, because a transcript's payloads
 * hold the tool schemas, whole tool inputs and results and the system prompt, none of which a
 * client wants and which can be megabytes: a result's text is cut to TOOL_OUTPUT_MAX there, and a
 * call's input is read only for the fields its label uses, each cut to LABEL_FIELD_MAX. The one
 * exception to the result cut is a result of a hub tool that hands back another agent's words
 * (REPLY_TOOLS, by the name of the call it answers), which a person reads whole: it is cut to
 * REPLY_OUTPUT_MAX instead, as the live event is (toolEvents.ts toolOutput). The payload
 * is stored as `json`, the text as the CLI wrote it (migration 32), which has no path or containment
 * operators, so each row the query reads is parsed into `jsonb` once, in the `stored` CTE; the
 * `OFFSET 0` of its subquery keeps Postgres from folding the parse into the places it is read,
 * which would parse the payload again at each (measured on a 4,000-entry transcript: 175 ms with it,
 * the same as the jsonb column took, and 400 ms without), and MATERIALIZED keeps the CTE computed
 * once for both its readers. The `index` is an entry's place among the messages, thinking and
 * tool blocks, counted in SQL too, so a page is the rows after an index with no scan in the
 * application. Entries are only ever appended, so an index never moves while this numbering
 * stands; a change to what is counted renumbers every session (adding thinking did), which the
 * client survives by checking the last entry it holds against the server's (Transcript.ts).
 *
 * A user's text is cut off at the library note (withoutLibraryNote) and the rules block (withoutRules)
 * the hub appended for the agent, and the hub's interrupt note in front of it is left out
 * (withoutInterruptNote). The message an interrupt
 * starts a turn with is one entry of several text blocks (the note, the messages carried over, the
 * new one), each with its own rules block, so the clean-up is done per block. A message the hub
 * itself sent the agent (the report of a session it dispatched, hubMessage.ts) is flagged `fromHub`
 * and shown without its wrapping, so it is never taken for the user's words; an entry of several
 * blocks is flagged when every block is the hub's or a task's (hubBlock). A user message's
 * `from` is the session the row records as its sender (fromSessionId, written by the session store
 * from the hub's note), else the hub for a message it wrapped or one the owner did not type (a
 * background task's notification, a compaction summary: typedByOwner), else the owner: rows stored
 * before senders were recorded read the same way, with no session.
 *
 * Every entry is scrubbed of the user's secret values as it is read (secrets/redact.ts). What a
 * turn stores is scrubbed already; this also catches rows stored before the scrubbing existed, and
 * a value that was saved as a secret only after it appeared. A text the reload cuts (a result's
 * output, a label's fields) is scrubbed before it is cut, as the live event's is: SQL hands over
 * the cut length plus the redactor's reach plus one ($4, the user's longest value), enough to hold
 * whole any value that starts before the cut and to tell whether the text goes on, and Redactor.cut
 * makes the cut, so a value straddling it never shows in part and the reload matches the live view.
 */

// One input field a label is made from (toolEvents.ts LABEL_FIELDS), cut as the label cuts it;
// null when it is neither a string nor a number. The field names are constants, never input.
const labelField = (key: string): string =>
  `'${key}', CASE jsonb_typeof("block"->'input'->'${key}')
     WHEN 'string' THEN to_jsonb(left("block"->'input'->>'${key}', ${LABEL_FIELD_MAX} + $4::int + 1))
     WHEN 'number' THEN "block"->'input'->'${key}'
   END`;

// The reply tools' names as an SQL list. They are constants, never input.
const replyToolList = REPLY_TOOLS.map((name) => `'${name}'`).join(', ');

const SQL = `
WITH "stored" AS MATERIALIZED (
  SELECT "id", "type", "fromSessionId", "payload",
    COALESCE("payload"->>'timestamp',
      to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS "timestamp"
  FROM (
    SELECT "id", "createdAt", "type", "fromSessionId", "payload"::jsonb AS "payload"
    FROM "sessionMessages"
    WHERE "sessionId" = $1 AND "subpath" = '' AND "type" IN ('user', 'assistant', 'attachment')
    OFFSET 0
  ) AS "parsed"
  WHERE "payload"->'isMeta' IS DISTINCT FROM 'true'::jsonb
    AND "payload"->'isSidechain' IS DISTINCT FROM 'true'::jsonb
), "entries" AS (
  SELECT "id", "timestamp", "fromSessionId",
    "payload"->'origin' AS "origin", "payload"->'isCompactSummary' AS "isCompactSummary",
    CASE WHEN "type" = 'attachment' THEN 'user' ELSE "type" END AS "role",
    ("type" = 'attachment') AS "midTurn",
    CASE
      WHEN "type" = 'attachment' THEN jsonb_build_array("payload"->'attachment'->'prompt')
      WHEN jsonb_typeof("payload"->'message'->'content') = 'string'
        THEN jsonb_build_array("payload"->'message'->'content')
      ELSE jsonb_path_query_array("payload"->'message'->'content', '$[*] ? (@.type == "text").text')
    END AS "texts"
  FROM "stored"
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
), "blocks" AS (
  SELECT "stored"."id", "stored"."type", "stored"."payload", "stored"."timestamp", "b"."block",
    "b"."ord"
  FROM "stored"
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof("stored"."payload"->'message'->'content') = 'array'
      THEN "stored"."payload"->'message'->'content' ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS "b"("block", "ord")
  WHERE "stored"."type" IN ('user', 'assistant')
), "uses" AS (
  SELECT "id", "ord", "timestamp", "block"->>'id' AS "toolId", "block"->>'name' AS "name",
    jsonb_build_object(${LABEL_FIELDS.map(labelField).join(', ')}) AS "input",
    "payload"->>'cwd' AS "cwd"
  FROM "blocks"
  WHERE "type" = 'assistant' AND "block"->>'type' = 'tool_use'
), "firstUses" AS (
  SELECT DISTINCT ON ("toolId") "toolId", "timestamp", "name"
  FROM "uses" ORDER BY "toolId", "id", "ord"
), "results" AS (
  SELECT "id", "ord", "timestamp", "block"->>'tool_use_id' AS "toolId",
    ("block"->'is_error') = 'true'::jsonb AS "isError",
    COALESCE(CASE jsonb_typeof("block"->'content')
      WHEN 'string' THEN "block"->>'content'
      WHEN 'array' THEN (
        SELECT string_agg("c"."part"->>'text', E'\\n' ORDER BY "c"."o")
        FROM jsonb_array_elements("block"->'content') WITH ORDINALITY AS "c"("part", "o")
        WHERE "c"."part"->>'type' = 'text'
      )
    END, '') AS "output",
    "payload"->'mcpMeta'->'_meta'->>'${CHILD_SESSION_META}' AS "childSessionId"
  FROM "blocks"
  WHERE "type" = 'user' AND "block"->>'type' = 'tool_result'
), "items" AS (
  SELECT "id", 0::bigint AS "ord", 'message' AS "kind", "role", "midTurn", "texts", "timestamp",
    "fromSessionId", "origin", "isCompactSummary", NULL::text AS "toolId", NULL::text AS "name", NULL::jsonb AS "input",
    NULL::text AS "cwd", NULL::boolean AS "isError", NULL::text AS "output",
    NULL::text AS "childSessionId", NULL::text AS "useTimestamp", NULL::text AS "useName"
  FROM "entries"
  WHERE EXISTS (
    SELECT 1 FROM jsonb_array_elements("texts") AS "t"
    WHERE jsonb_typeof("t") = 'string' AND trim("t" #>> '{}') <> ''
  )
  UNION ALL
  SELECT "id", "ord", 'toolUse', NULL, NULL, NULL, "timestamp", NULL, NULL, NULL, "toolId", "name", "input",
    "cwd", NULL, NULL, NULL, NULL, NULL
  FROM "uses"
  UNION ALL
  SELECT "results"."id", "results"."ord", 'toolResult', NULL, NULL, NULL, "results"."timestamp",
    NULL, NULL, NULL, "results"."toolId", NULL, NULL, NULL, "results"."isError",
    left("results"."output", CASE WHEN "firstUses"."name" IN (${replyToolList})
      THEN ${REPLY_OUTPUT_MAX} ELSE ${TOOL_OUTPUT_MAX} END + $4::int + 1),
    "results"."childSessionId", "firstUses"."timestamp", "firstUses"."name"
  FROM "results" LEFT JOIN "firstUses" ON "firstUses"."toolId" = "results"."toolId"
  UNION ALL
  SELECT "id", "ord", 'thinking', NULL, NULL, jsonb_build_array("block"->'thinking'), "timestamp",
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM "blocks"
  WHERE "type" = 'assistant' AND "block"->>'type' = 'thinking'
    AND trim(COALESCE("block"->>'thinking', '')) <> ''
), "indexed" AS (
  SELECT *, row_number() OVER (ORDER BY "id", "ord") - 1 AS "index" FROM "items"
), "page" AS (
  SELECT * FROM "indexed" WHERE "index" > $2 ORDER BY "index" LIMIT $3
)
SELECT (SELECT count(*) FROM "items") AS "total", "page".*
FROM (SELECT 1) AS "one"
LEFT JOIN "page" ON true
ORDER BY "page"."index"`;

interface Row {
  total: number;
  index: number | null;
  kind: 'message' | 'toolUse' | 'toolResult' | 'thinking' | null;
  role: 'user' | 'assistant' | null;
  midTurn: boolean | null;
  texts: Array<unknown> | null;
  timestamp: string | null;
  fromSessionId: string | null;
  // the entry's origin and compaction flag as the CLI wrote them (typedByOwner)
  origin: unknown;
  isCompactSummary: unknown;
  toolId: string | null;
  name: string | null;
  input: Record<string, unknown> | null;
  cwd: string | null;
  isError: boolean | null;
  output: string | null;
  childSessionId: string | null;
  // the timestamp and name of the call a result answers; null when the call is not stored
  useTimestamp: string | null;
  useName: string | null;
}

// The string elements of a text list: a block that is not text has none.
const strings = (texts: Array<unknown>): Array<string> =>
  texts.filter((text): text is string => typeof text === 'string');

interface Words {
  text: string;
  rulesAdded: boolean;
  interrupted: boolean;
  // every block is the hub's or a background task's (hubBlock)
  fromHub: boolean;
  // the blocks someone typed, each without the hub's additions: what a quote of the owner's or a
  // lead's words is looked for in, in a row that holds one message (mergedRow, planning/checks.ts)
  typed: Array<string>;
}

const TASK_NOTIFICATION = '<task-notification>';

/*
 * Whether one text block of a user entry is not words someone typed: a message the hub wrapped as
 * its own (a wake-up with a dispatched session's report, a board message, a nudge: hubMessage.ts),
 * or a background task's notification, which the CLI may store with no origin to say so. A row that
 * starts a turn after an interrupt or a resume carries several messages as blocks of one entry, so
 * each block is judged by itself: the owner's text beside a wake-up is theirs, the wake-up is not.
 */
export const hubBlock = (text: string): boolean =>
  withoutHubMessage(text).fromHub || text.trimStart().startsWith(TASK_NOTIFICATION);

// A user message's own words: no hub note, and each block without the rules appended to it; a hub
// message is one block, its text without the wrapping. The live messageDelivered reads a message
// the same way (dispatch.ts).
export const userWords = (texts: Array<unknown>): Words => {
  const blocks = strings(texts);
  const [only] = blocks;
  if (blocks.length === 1 && only !== undefined) {
    const hub = withoutHubMessage(only);
    if (hub.fromHub) {
      return { text: hub.text, rulesAdded: false, interrupted: false, fromHub: true, typed: [] };
    }
  }
  const { texts: own, interrupted } = withoutInterruptNote(blocks);
  // the library note is the last block the hub appends, after the rules block
  const cleaned = own.map((block) => withoutRules(withoutLibraryNote(block).text));
  // a block the hub opened with its own block (a back brief, an addendum, an approval, a
  // consultant's question) is typed only after it: the hub's words in front are never the sender's
  const typed = cleaned
    .filter((block) => !hubBlock(block.text))
    .map((block) => afterHubBlock(block.text));
  return {
    text: cleaned.map((block) => block.text).join('\n\n'),
    rulesAdded: cleaned.some((block) => block.rulesAdded),
    interrupted,
    fromHub: cleaned.length > 0 && typed.length === 0,
    typed,
  };
};

/*
 * Whether a stored user entry holds more than one message. The first message of a turn an interrupt
 * or a resume started carries the messages before it as blocks of one row, and the row records one
 * sender for all of them, the last one's (sessions/turns.ts). A message anyone sends is one block, so
 * a row of more than one block, the interrupt's note aside, merged several, and who wrote each block
 * but the last is not on record.
 */
export const mergedRow = (texts: Array<unknown>): boolean =>
  withoutInterruptNote(strings(texts)).texts.length > 1;

/*
 * What someone typed in a user message, judged the one way for a stored row and for the copy the hub
 * holds of a message it handed a running turn that the CLI has not stored yet (openingMessage.ts):
 * the blocks they typed, each without the hub's additions and with the hub's wrapped messages and
 * task notifications dropped, and of a block that opens with the hub's block only what follows it
 * (userWords), and whether the message merged several (mergedRow), in
 * which case who typed each block is not on record and none of them is taken as anyone's words.
 */
export const typedWords = (texts: Array<unknown>): { blocks: Array<string>; merged: boolean } => ({
  blocks: userWords(texts).typed,
  merged: mergedRow(texts),
});

/*
 * Whether a stored `user` entry was typed by the owner, from the fields the CLI writes on it: its
 * origin is the human (origin.kind "human"), or it has no origin (CLIs older than the field), and it
 * is not a compaction summary. The CLI also stores as `user` entries text the owner never typed:
 * background task notifications (origin.kind "task-notification", whose summary carries the command
 * description the agent chose) and the summary that replaces a compacted conversation, which the
 * model wrote. Only an entry this answers true for is the owner's words, and of it only the blocks
 * userWords keeps as typed: the transcript labels the rest as the hub's (senderOf), a message folded
 * into a running turn (midTurn) included, and the planning tool never takes them as a quote of the
 * owner (planning/checks.ts).
 */
export const typedByOwner = (entry: { origin?: unknown; isCompactSummary?: unknown }): boolean => {
  if (entry.isCompactSummary === true) return false;
  const { origin } = entry;
  if (origin === undefined || origin === null) return true;
  return typeof origin === 'object' && (origin as Record<string, unknown>)['kind'] === 'human';
};

// Who sent a user message: the session the row records, else the hub when it wrapped the message
// as its own or the owner did not type it (typedByOwner), else the owner.
export const senderOf = (
  fromSessionId: string | null,
  fromHub: boolean,
  ownerTyped = true,
): Sender => {
  if (fromSessionId !== null) return { kind: 'session', sessionId: fromSessionId };
  return fromHub || !ownerTyped ? { kind: 'hub' } : { kind: 'user' };
};

type Entry = Transcript['messages'][number];

const messageOf = (row: Row, index: number): Entry | null => {
  if (row.role === null || row.texts === null) return null;
  const timestamp = row.timestamp ?? '';
  const midTurn = row.midTurn === true;
  if (row.role === 'assistant') {
    return {
      type: 'message',
      index,
      role: 'assistant',
      text: strings(row.texts).join('\n\n'),
      timestamp,
      midTurn,
      rulesAdded: false,
      interrupted: false,
      fromHub: false,
    };
  }
  const { typed: _typed, ...words } = userWords(row.texts);
  return {
    type: 'message',
    index,
    role: 'user',
    ...words,
    timestamp,
    midTurn,
    from: senderOf(
      row.fromSessionId,
      words.fromHub,
      typedByOwner({ origin: row.origin, isCompactSummary: row.isCompactSummary }),
    ),
  };
};

// A stored thinking block, its text whole: the live thinking event is not cut either.
const thinkingOf = (row: Row, index: number): Entry | null => {
  const [text] = strings(row.texts ?? []);
  return text === undefined
    ? null
    : { type: 'thinking', index, text, timestamp: row.timestamp ?? '' };
};

// A stored call or result as the live event made it (claude/toolEvents.ts), scrubbed before its cut.
const toolOf = (row: Row, index: number, redactor: Redactor): Entry | null => {
  if (row.toolId === null) return null;
  const timestamp = row.timestamp ?? '';
  if (row.kind === 'toolUse') {
    const name = row.name ?? '';
    return {
      type: 'toolUse',
      index,
      id: row.toolId,
      name,
      label: toolLabel(name, row.input ?? {}, row.cwd, redactor),
      startedAt: timestamp,
    };
  }
  const child = row.useName === DISPATCH_TOOL ? row.childSessionId : null;
  return {
    type: 'toolResult',
    index,
    id: row.toolId,
    ok: row.isError !== true,
    output: redactor.cut(row.output ?? '', outputMaxFor(row.useName ?? undefined)),
    durationMs: row.useTimestamp === null ? 0 : durationBetween(row.useTimestamp, timestamp),
    ...(child === null ? {} : { childSessionId: child }),
  };
};

const entryOf = (row: Row, index: number, redactor: Redactor): Entry | null => {
  if (row.kind === 'message') return messageOf(row, index);
  if (row.kind === 'thinking') return thinkingOf(row, index);
  return toolOf(row, index, redactor);
};

// The user's own session, or notFound; invalid paging input then throws ValiError (400).
export const findTranscript = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<Transcript> => {
  const session = await ownedSession(userId, sessionId);
  const { limit = TRANSCRIPT_DEFAULT_LIMIT, after } = v.parse(TranscriptQuerySchema, input);
  // first, since how much SQL hands over past a cut depends on the user's longest value
  const redactor = await loadRedactor(userId);
  const rows = await sequelize.query<Row>(SQL, {
    bind: [session.id, after ?? -1, limit, redactor.reach],
    type: QueryTypes.SELECT,
  });
  const messages: Transcript['messages'] = [];
  for (const row of rows) {
    if (row.index === null) continue;
    const entry = entryOf(row, row.index, redactor);
    if (entry !== null) messages.push(redactor.value(entry));
  }
  return { messages, total: rows[0]?.total ?? 0 };
};
