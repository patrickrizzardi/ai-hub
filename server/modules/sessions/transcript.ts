// cspell:words ORDINALITY
import * as v from 'valibot';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import {
  TRANSCRIPT_DEFAULT_LIMIT,
  TranscriptQuerySchema,
} from '../../../shared/validation/Transcript';
import type { Sender, Transcript } from '../../../shared/validation/Transcript';
import type { SessionFile } from '../../../shared/validation/SessionFile';
import type { SessionImage } from '../../../shared/validation/SessionImage';
import {
  outputMaxFor,
  REPLY_OUTPUT_MAX,
  REPLY_TOOLS,
  TOOL_OUTPUT_MAX,
} from '../../../shared/validation/ToolEvent';
import { withoutLibraryNote } from '../claude/context/libraryNote';
import { withoutNotes } from '../claude/context/relevanceNotes';
import { withoutRules } from '../claude/context/relevanceRules';
import { isAttachmentBlock } from '../claude/turnInput';
import { PROMPT_TAGS } from '../claude/promptTags';
import {
  ASK_USER_TOOL,
  CHILD_SESSION_META,
  DISPATCH_TOOL,
  QUESTION_META,
  SHARE_FILE_TOOL,
  SHARE_IMAGE_TOOL,
  SHARED_FILE_META,
  SHARED_IMAGE_META,
  durationBetween,
  toolLabel,
} from '../claude/toolEvents';
import { FILE_COLUMNS, toFile } from '../files/store';
import type { FileRow } from '../files/store';
import { IMAGE_COLUMNS, toImage } from '../images/store';
import type { ImageRow } from '../images/store';
import type { Redactor } from '../secrets/redact';
import { loadRedactor } from '../secrets/userRedactor';
import { afterHubBlock, withoutHubMessage } from './hubMessage';
import { withoutInterruptNote } from './interruptNote';
import { ownedSession } from './sessions';
import { BLOCKS_CTE, labelInput, ORDERED_BLOCKS_PATH, storedCte } from './transcriptSql';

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
 * is read for. Within one entry its text, thinking and tool blocks come out in the order the entry holds
 * them (a message sorts at its first text block, among the ordered blocks of transcriptSql.ts); the
 * CLI writes one block per entry, so that ordering rarely matters.
 *
 * The "stored" and "blocks" CTEs and the label's input fields are in transcriptSql.ts, which the
 * tool-call capture (usageStats/toolCapture.ts) reads the same rows with.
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
 * once for both its readers. Only the tool calls, results and thinking blocks of a row's content
 * are taken apart into rows of their own (`blocks`), filtered before they are split and without the
 * payload beside each: an image block is megabytes of base64, and copying it through the CTEs was
 * most of a page's time for a session with images; what is left is the parse, which no query can
 * skip (`git log --grep=jsonb_path_query_array`). The `index` is an
 * entry's place among the messages, thinking, tool blocks and shared images, counted in SQL too, so
 * a page is the rows after an index with no scan in the application. Entries are only ever
 * appended, so an index never moves while this numbering stands; a change to what is counted
 * renumbers every session (adding thinking did), which the client survives by checking the last
 * entry it holds against the server's (Transcript.ts).
 *
 * Files (files/, migration 151) ride on their message the same way, in `files`, from their own table.
 * Images (images/, migration 88) are read from their own table, never from the payload. A user
 * message carries `images`, those whose messageId is the uuid the hub stamped on it (a user
 * entry's own uuid, a queued command's source_uuid; images/send.ts), in their position: one query
 * per page (pageImages), metadata only. A message of images alone has no text and counts as an
 * entry only because such images exist, which they do from before the CLI stores the row, and
 * cannot be deleted once sent, so the count never moves. A queued command's prompt is a list of
 * blocks when it carried images, and its text blocks are its words. An image an agent shared is an
 * `image` entry right after the result of its share_image call, found by the id that result's
 * `_meta` carries (SHARED_IMAGE_META), sorted after the result within its row (`sub`). A file an
 * agent shared is a `file` entry in the same place, found by SHARED_FILE_META. These kinds
 * exist only in sessions that used images or share_file, so no older session is renumbered.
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

// A uuid's text, for a stored message id that must be one before it is cast. A constant.
const UUID_PATTERN =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

// The reply tools' names as an SQL list. They are constants, never input.
const replyToolList = REPLY_TOOLS.map((name) => `'${name}'`).join(', ');

const SQL = `
WITH ${storedCte()}, "entries" AS (
  SELECT "id", "timestamp", "fromSessionId",
    "payload"->'origin' AS "origin", "payload"->'isCompactSummary' AS "isCompactSummary",
    CASE WHEN "type" = 'attachment' THEN 'user' ELSE "type" END AS "role",
    ("type" = 'attachment') AS "midTurn",
    CASE WHEN "type" = 'attachment' THEN "payload"->'attachment'->>'source_uuid'
      ELSE "payload"->>'uuid' END AS "messageUuid",
    CASE
      WHEN "type" = 'attachment' AND jsonb_typeof("payload"->'attachment'->'prompt') = 'array'
        THEN jsonb_path_query_array("payload"->'attachment'->'prompt', '$[*] ? (@.type == "text").text')
      WHEN "type" = 'attachment' THEN jsonb_build_array("payload"->'attachment'->'prompt')
      WHEN jsonb_typeof("payload"->'message'->'content') = 'string'
        THEN jsonb_build_array("payload"->'message'->'content')
      ELSE jsonb_path_query_array("payload"->'message'->'content', '$[*] ? (@.type == "text").text')
    END AS "texts",
    -- where the entry's first text block stands among its ordered blocks (BLOCKS_CTE's ord), so the
    -- message sorts among the entry's thinking and tool blocks in the order the entry holds them
    CASE WHEN jsonb_typeof("payload"->'message'->'content') = 'array' THEN (
      SELECT min("t"."position")
      FROM jsonb_array_elements(jsonb_path_query_array("payload"->'message'->'content', '${ORDERED_BLOCKS_PATH}'))
        WITH ORDINALITY AS "t"("block", "position")
      WHERE "t"."block"->>'type' = 'text'
    ) END AS "textOrd"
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
), ${BLOCKS_CTE}, "uses" AS (
  SELECT "id", "ord", "timestamp", "useId" AS "toolId", "name",
    ${labelInput('$4')} AS "input",
    "cwd"
  FROM "blocks"
  WHERE "type" = 'assistant' AND "kind" = 'tool_use'
), "firstUses" AS (
  SELECT DISTINCT ON ("toolId") "toolId", "timestamp", "name"
  FROM "uses" ORDER BY "toolId", "id", "ord"
), "results" AS (
  SELECT "id", "ord", "timestamp", "resultFor" AS "toolId",
    "isError" = 'true'::jsonb AS "isError",
    COALESCE("output", '') AS "output",
    "meta"->>'${CHILD_SESSION_META}' AS "childSessionId",
    "meta"->>'${SHARED_IMAGE_META}' AS "imageId",
    "meta"->>'${SHARED_FILE_META}' AS "fileId",
    "meta"->>'${QUESTION_META}' AS "questionId"
  FROM "blocks"
  WHERE "type" = 'user' AND "kind" = 'tool_result'
), "items" AS (
  SELECT "id", COALESCE("textOrd", 0)::bigint AS "ord", 0 AS "sub", 'message' AS "kind", "role", "midTurn", "texts", "timestamp",
    "fromSessionId", "origin", "isCompactSummary", NULL::text AS "toolId", NULL::text AS "name", NULL::jsonb AS "input",
    NULL::text AS "cwd", NULL::boolean AS "isError", NULL::text AS "output",
    NULL::text AS "childSessionId", NULL::text AS "useTimestamp", NULL::text AS "useName",
    "messageUuid", NULL::text AS "imageId", NULL::text AS "questionId", NULL::text AS "fileId"
  FROM "entries"
  WHERE EXISTS (
    SELECT 1 FROM jsonb_array_elements("texts") AS "t"
    WHERE jsonb_typeof("t") = 'string' AND trim("t" #>> '{}') <> ''
  ) OR ("role" = 'user' AND "messageUuid" ~ '${UUID_PATTERN}' AND (EXISTS (
    SELECT 1 FROM "sessionImages" AS "i"
    WHERE "i"."sessionId" = $1 AND "i"."messageId" = "messageUuid"::uuid
  ) OR EXISTS (
    SELECT 1 FROM "sessionFiles" AS "f"
    WHERE "f"."sessionId" = $1 AND "f"."messageId" = "messageUuid"::uuid
  )))
  UNION ALL
  SELECT "id", "ord", 0, 'toolUse', NULL, NULL, NULL, "timestamp", NULL, NULL, NULL, "toolId", "name", "input",
    "cwd", NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM "uses"
  UNION ALL
  SELECT "results"."id", "results"."ord", 0, 'toolResult', NULL, NULL, NULL, "results"."timestamp",
    NULL, NULL, NULL, "results"."toolId", NULL, NULL, NULL, "results"."isError",
    left("results"."output", CASE WHEN "firstUses"."name" IN (${replyToolList})
      THEN ${REPLY_OUTPUT_MAX} ELSE ${TOOL_OUTPUT_MAX} END + $4::int + 1),
    "results"."childSessionId", "firstUses"."timestamp", "firstUses"."name", NULL, NULL,
    "results"."questionId", NULL
  FROM "results" LEFT JOIN "firstUses" ON "firstUses"."toolId" = "results"."toolId"
  UNION ALL
  SELECT "results"."id", "results"."ord", 1, 'image', NULL, NULL, NULL, "results"."timestamp",
    NULL, NULL, NULL, "results"."toolId", NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    "results"."imageId", NULL, NULL
  FROM "results" JOIN "firstUses" ON "firstUses"."toolId" = "results"."toolId"
  WHERE "results"."imageId" IS NOT NULL AND "firstUses"."name" = '${SHARE_IMAGE_TOOL}'
  UNION ALL
  SELECT "results"."id", "results"."ord", 1, 'file', NULL, NULL, NULL, "results"."timestamp",
    NULL, NULL, NULL, "results"."toolId", NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    NULL, NULL, "results"."fileId"
  FROM "results" JOIN "firstUses" ON "firstUses"."toolId" = "results"."toolId"
  WHERE "results"."fileId" IS NOT NULL AND "firstUses"."name" = '${SHARE_FILE_TOOL}'
  UNION ALL
  SELECT "id", "ord", 0, 'thinking', NULL, NULL, jsonb_build_array("thinking"), "timestamp",
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM "blocks"
  WHERE "type" = 'assistant' AND "kind" = 'thinking'
    AND trim(COALESCE("thinking", '')) <> ''
), "indexed" AS (
  SELECT *, row_number() OVER (ORDER BY "id", "ord", "sub") - 1 AS "index" FROM "items"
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
  kind: 'message' | 'toolUse' | 'toolResult' | 'thinking' | 'image' | 'file' | null;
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
  // a message's uuid as the hub stamped it (a user entry's own, a queued command's source_uuid)
  messageUuid: string | null;
  // an image entry's image: the id share_image put in its result's _meta
  imageId: string | null;
  // a question tool result's question: the id ask_user_question put in its _meta
  questionId: string | null;
  // a file entry's file: the id share_file put in its result's _meta
  fileId: string | null;
}

// A page's images: a user message's by its uuid, in their order, and an agent's by id.
interface PageImages {
  byMessage: Map<string, Array<SessionImage>>;
  byId: Map<string, SessionImage>;
  // a user message's files by its uuid, in their order
  filesByMessage: Map<string, Array<SessionFile>>;
  // the files an agent shared, by id
  sharedFilesById: Map<string, SessionFile>;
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
  // the blocks someone typed, each without the hub's additions: what a quote of the owner's words
  // is looked for in, in a row that holds one message (mergedRow, planning/quotes.ts)
  typed: Array<string>;
}

const TASK_NOTIFICATION = `<${PROMPT_TAGS.taskNotification}>`;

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
  // a file's text block is not words (claude/turnInput.ts isAttachmentBlock)
  const blocks = strings(texts).filter((block) => !isAttachmentBlock(block));
  const [only] = blocks;
  if (blocks.length === 1 && only !== undefined) {
    const hub = withoutHubMessage(only);
    if (hub.fromHub) {
      return { text: hub.text, rulesAdded: false, interrupted: false, fromHub: true, typed: [] };
    }
  }
  const { texts: own, interrupted } = withoutInterruptNote(blocks);
  // the library note is the last block the hub appends, after the notes blocks, which come after the
  // rules block
  const cleaned = own.map((block) =>
    withoutRules(withoutNotes(withoutLibraryNote(block).text).text),
  );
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
 * but the last is not on record. A file's text block (claude/turnInput.ts isAttachmentBlock) is part
 * of the one message it rides in, not another one.
 */
export const mergedRow = (texts: Array<unknown>): boolean =>
  withoutInterruptNote(strings(texts).filter((block) => !isAttachmentBlock(block))).texts.length >
  1;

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

const messageOf = (row: Row, index: number, images: PageImages): Entry | null => {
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
  const carried = row.messageUuid === null ? undefined : images.byMessage.get(row.messageUuid);
  const carriedFiles =
    row.messageUuid === null ? undefined : images.filesByMessage.get(row.messageUuid);
  return {
    type: 'message',
    index,
    role: 'user',
    ...(row.messageUuid === null ? {} : { id: row.messageUuid }),
    ...words,
    ...(carried === undefined ? {} : { images: carried }),
    ...(carriedFiles === undefined ? {} : { files: carriedFiles }),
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
  const question = row.useName === ASK_USER_TOOL ? row.questionId : null;
  return {
    type: 'toolResult',
    index,
    id: row.toolId,
    ok: row.isError !== true,
    output: redactor.cut(row.output ?? '', outputMaxFor(row.useName ?? undefined)),
    durationMs: row.useTimestamp === null ? 0 : durationBetween(row.useTimestamp, timestamp),
    ...(child === null ? {} : { childSessionId: child }),
    ...(question === null ? {} : { questionId: question }),
  };
};

// An image an agent shared, under the result of the call that shared it.
const imageOf = (row: Row, index: number, images: PageImages): Entry | null => {
  const image = row.imageId === null ? undefined : images.byId.get(row.imageId);
  return image === undefined ? null : { type: 'image', index, image };
};

// A file an agent shared, under the result of the call that shared it.
const fileOf = (row: Row, index: number, images: PageImages): Entry | null => {
  const file = row.fileId === null ? undefined : images.sharedFilesById.get(row.fileId);
  return file === undefined ? null : { type: 'file', index, file };
};

const entryOf = (row: Row, index: number, redactor: Redactor, images: PageImages): Entry | null => {
  if (row.kind === 'message') return messageOf(row, index, images);
  if (row.kind === 'image') return imageOf(row, index, images);
  if (row.kind === 'file') return fileOf(row, index, images);
  if (row.kind === 'thinking') return thinkingOf(row, index);
  return toolOf(row, index, redactor);
};

const UUID = new RegExp(UUID_PATTERN);

// The images of a page's user messages and agent image entries, in one query of the image table's
// metadata, never its bytes.
const pageImages = async (sessionId: string, rows: Array<Row>): Promise<PageImages> => {
  const messageIds = rows.flatMap((row) =>
    row.kind === 'message' && row.role === 'user' && UUID.test(row.messageUuid ?? '')
      ? [row.messageUuid ?? '']
      : [],
  );
  const imageIds = rows.flatMap((row) =>
    row.kind === 'image' && UUID.test(row.imageId ?? '') ? [row.imageId ?? ''] : [],
  );
  const sharedFileIds = rows.flatMap((row) =>
    row.kind === 'file' && UUID.test(row.fileId ?? '') ? [row.fileId ?? ''] : [],
  );
  const found: PageImages = {
    byMessage: new Map(),
    byId: new Map(),
    filesByMessage: new Map(),
    sharedFilesById: new Map(),
  };
  if (messageIds.length === 0 && imageIds.length === 0 && sharedFileIds.length === 0) return found;
  const stored = await sequelize.query<ImageRow>(
    `SELECT ${IMAGE_COLUMNS} FROM "sessionImages"
     WHERE "sessionId" = $1 AND ("messageId" = ANY($2::uuid[]) OR "id" = ANY($3::uuid[]))
     ORDER BY "position" NULLS LAST, "createdAt", "id"`,
    { bind: [sessionId, messageIds, imageIds], type: QueryTypes.SELECT },
  );
  for (const row of stored) {
    const image = toImage(row);
    found.byId.set(image.id, image);
    if (image.source !== 'agent' && image.messageId !== null) {
      const list = found.byMessage.get(image.messageId) ?? [];
      list.push(image);
      found.byMessage.set(image.messageId, list);
    }
  }
  if (messageIds.length === 0 && sharedFileIds.length === 0) return found;
  const storedFiles = await sequelize.query<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM "sessionFiles"
     WHERE "sessionId" = $1
       AND ("messageId" = ANY($2::uuid[]) OR ("source" = 'agent' AND "id" = ANY($3::uuid[])))
     ORDER BY "position", "createdAt", "id"`,
    { bind: [sessionId, messageIds, sharedFileIds], type: QueryTypes.SELECT },
  );
  for (const row of storedFiles) {
    const file = toFile(row);
    if (file.source === 'agent') {
      found.sharedFilesById.set(file.id, file);
      continue;
    }
    if (file.messageId === null) continue;
    const list = found.filesByMessage.get(file.messageId) ?? [];
    list.push(file);
    found.filesByMessage.set(file.messageId, list);
  }
  return found;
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
  const images = await pageImages(session.id, rows);
  const messages: Transcript['messages'] = [];
  for (const row of rows) {
    if (row.index === null) continue;
    const entry = entryOf(row, row.index, redactor, images);
    if (entry !== null) messages.push(redactor.value(entry));
  }
  return { messages, total: rows[0]?.total ?? 0 };
};
