import {
  REPLY_OUTPUT_MAX,
  REPLY_TOOLS,
  TOOL_OUTPUT_MAX,
} from '../../../shared/validation/ToolEvent';
import {
  CHILD_SESSION_META,
  DISCUSS_META,
  LABEL_FIELD_MAX,
  LABEL_FIELDS,
  QUESTION_META,
  SHARE_FILE_TOOL,
  SHARE_IMAGE_TOOL,
  SHARED_FILE_META,
  SHARED_IMAGE_META,
} from '../claude/toolEvents';

/*
 * The SQL that reads a session's stored transcript (sessionMessages) down to its content blocks,
 * shared by the transcript reload (transcript.ts, which says why each part is shaped as it is) and
 * the tool-call capture (usageStats/toolCapture.ts), so both read the same rows the same way and a
 * captured call has the label and duration the session view shows. Both bind $1 the session's id.
 */

/*
 * A stored payload as jsonb with every NUL dropped. The payload column is `json`, the text exactly
 * as the CLI wrote it (migration 32), so a tool result that printed binary is stored with the
 * escape \u0000 in a string, and jsonb accepts that escape but `->>` cannot turn it into text
 * ("unsupported Unicode escape sequence"), which failed every read of the session. The stored copy
 * is left as written (a resume sends it back to the API byte for byte, and the NUL can still arrive
 * on a new row); the read drops it. Only the escape is a NUL: it counts when an even number of
 * backslashes precede it, so `\\u0000` (a backslash and the text u0000) is kept as written. The
 * pairs before it are captured and put back, and the lookbehind lets back-to-back escapes match.
 */
const NUL_FREE_JSONB = String.raw`(CASE WHEN strpos("payload"::text, '\u0000') > 0
    THEN regexp_replace("payload"::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1', 'g')
    ELSE "payload"::text END)::jsonb`;

/*
 * The CTE "stored": the main transcript's user, assistant and attachment rows, each payload parsed
 * into jsonb once, with the entry's timestamp (the CLI's, else the row's createdAt). `where` narrows
 * the rows read before any payload is parsed; it is SQL written by the caller, never input.
 */
export const TRANSCRIPT_TYPES_SQL = `('user', 'assistant', 'attachment')`;

export const MESSAGE_TEXTS_SQL = `CASE
    WHEN "type" = 'attachment' AND jsonb_typeof("payload"->'attachment'->'prompt') = 'array'
      THEN jsonb_path_query_array("payload"->'attachment'->'prompt', '$[*] ? (@.type == "text").text')
    WHEN "type" = 'attachment' THEN jsonb_build_array("payload"->'attachment'->'prompt')
    WHEN jsonb_typeof("payload"->'message'->'content') = 'string'
      THEN jsonb_build_array("payload"->'message'->'content')
    WHEN jsonb_typeof("payload"->'message'->'content') = 'array'
      THEN jsonb_path_query_array("payload"->'message'->'content', '$[*] ? (@.type == "text").text')
  END`;

export const storedCte = (
  where = 'true',
  sessionMatch = '"sessionId" = $1',
): string => `"stored" AS MATERIALIZED (
  SELECT "id", "sessionId", "type", "fromSessionId", "payload",
    COALESCE("payload"->>'timestamp',
      to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS "timestamp"
  FROM (
    SELECT "id", "sessionId", "createdAt", "type", "fromSessionId", ${NUL_FREE_JSONB} AS "payload"
    FROM "sessionMessages"
    WHERE ${sessionMatch} AND "subpath" = '' AND "type" IN ${TRANSCRIPT_TYPES_SQL}
      AND ${where}
    OFFSET 0
  ) AS "parsed"
  WHERE "payload"->'isMeta' IS DISTINCT FROM 'true'::jsonb
    AND "payload"->'isSidechain' IS DISTINCT FROM 'true'::jsonb
)`;

/*
 * The content blocks an entry's rows are taken from: the ones that carry words, calls or results.
 * A block's `ord` is its place among these, so a message's text (BLOCK_ORDINALS_SQL below) and a
 * thinking or tool block of the same entry sort in the order the entry holds them. An image block
 * is left out here, before it is split, since its base64 can be megabytes.
 */
const ORDERED_BLOCKS_PATH =
  '$[*] ? (@.type == "tool_use" || @.type == "tool_result" || @.type == "thinking" || @.type == "text")';

/*
 * The CTE "blocks", over "stored": each tool call, tool result and thinking block of a user or
 * assistant entry as a row, with the entry's id, type and timestamp, the block's place in it (ord),
 * a call's id, name, input and working directory, a result's call id, error flag, text and _meta.
 */
export const BLOCKS_CTE = `"blocks" AS (
  SELECT "stored"."id", "stored"."type", "stored"."timestamp", "b"."ord",
    "b"."block"->>'type' AS "kind",
    "b"."block"->>'id' AS "useId", "b"."block"->>'name' AS "name", "b"."block"->'input' AS "input",
    "b"."block"->>'tool_use_id' AS "resultFor", "b"."block"->'is_error' AS "isError",
    CASE jsonb_typeof("b"."block"->'content')
      WHEN 'string' THEN "b"."block"->>'content'
      WHEN 'array' THEN (
        SELECT string_agg("c"."part"->>'text', E'\\n' ORDER BY "c"."o")
        FROM jsonb_array_elements("b"."block"->'content') WITH ORDINALITY AS "c"("part", "o")
        WHERE "c"."part"->>'type' = 'text'
      )
    END AS "output",
    "b"."block"->>'thinking' AS "thinking",
    CASE WHEN "stored"."type" = 'assistant' THEN "stored"."payload"->>'cwd' END AS "cwd",
    CASE WHEN "b"."block"->>'type' = 'tool_result'
      THEN "stored"."payload"->'mcpMeta'->'_meta' END AS "meta"
  FROM "stored"
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof("stored"."payload"->'message'->'content') = 'array'
      THEN jsonb_path_query_array("stored"."payload"->'message'->'content', '${ORDERED_BLOCKS_PATH}')
      ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS "b"("block", "ord")
  WHERE "stored"."type" IN ('user', 'assistant')
    AND "b"."block"->>'type' <> 'text'
)`;

// One input field a label is made from (toolEvents.ts LABEL_FIELDS), cut as the label cuts it, plus
// the redactor's reach (the placeholder `reachBind`) plus one; null when it is neither a string nor a
// number. The field names are constants, never input.
const labelField = (key: string, reachBind: string): string =>
  `'${key}', CASE jsonb_typeof("input"->'${key}')
     WHEN 'string' THEN to_jsonb(left("input"->>'${key}', ${LABEL_FIELD_MAX} + ${reachBind}::int + 1))
     WHEN 'number' THEN "input"->'${key}'
   END`;

// A call's input (a "blocks" row's "input") narrowed to the fields its label is made from.
export const labelInput = (reachBind: string): string =>
  `jsonb_build_object(${LABEL_FIELDS.map((key) => labelField(key, reachBind)).join(', ')})`;

export const UUID_PATTERN =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

const replyToolList = REPLY_TOOLS.map((name) => `'${name}'`).join(', ');

export type FirstUseSource = 'stored' | 'storedAndBatch';

const firstUsesCte = (source: FirstUseSource): string =>
  source === 'stored'
    ? `"firstUses" AS NOT MATERIALIZED (
  SELECT "toolId", "startedAt" AS "timestamp", "name" FROM "sessionToolUses" WHERE "sessionId" = $1
)`
    : `"batchUses" AS (
  SELECT DISTINCT ON ("toolId") "toolId", "timestamp", "name"
  FROM "uses" WHERE "toolId" IS NOT NULL ORDER BY "toolId", "id", "ord"
), "firstUses" AS (
  SELECT DISTINCT ON ("toolId") "toolId", "timestamp", "name"
  FROM (
    SELECT "toolId", "startedAt" AS "timestamp", "name", 0 AS "rank"
    FROM "sessionToolUses"
    WHERE "sessionId" = $1 AND "toolId" IN (SELECT "toolId" FROM "results")
    UNION ALL
    SELECT "toolId", "timestamp", "name", 1 FROM "batchUses"
  ) AS "candidates"
  ORDER BY "toolId", "rank"
)`;

export const itemsCte = (
  rowsWhere: string,
  source: FirstUseSource,
): string => `${storedCte(rowsWhere)}, "entries" AS (
  SELECT "id", "timestamp", "fromSessionId",
    "payload"->'origin' AS "origin", "payload"->'isCompactSummary' AS "isCompactSummary",
    ("type" = 'assistant' AND "payload"->'message'->>'model' = '<synthetic>') AS "synthetic",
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
    ${labelInput('$2')} AS "input",
    "cwd"
  FROM "blocks"
  WHERE "type" = 'assistant' AND "kind" = 'tool_use'
), "results" AS (
  SELECT "id", "ord", "timestamp", "resultFor" AS "toolId",
    "isError" = 'true'::jsonb AS "isError",
    COALESCE("output", '') AS "output",
    "meta"->>'${CHILD_SESSION_META}' AS "childSessionId",
    "meta"->>'${SHARED_IMAGE_META}' AS "imageId",
    "meta"->>'${SHARED_FILE_META}' AS "fileId",
    "meta"->>'${QUESTION_META}' AS "questionId",
    "meta"->>'${DISCUSS_META}' AS "discussFirst"
  FROM "blocks"
  WHERE "type" = 'user' AND "kind" = 'tool_result'
), ${firstUsesCte(source)}, "items" AS (
  SELECT "id", COALESCE("textOrd", 0)::bigint AS "ord", 0 AS "sub", 'message' AS "kind", "role", "midTurn", "texts", "timestamp",
    "fromSessionId", "origin", "isCompactSummary", NULL::text AS "toolId", NULL::text AS "name", NULL::jsonb AS "input",
    NULL::text AS "cwd", NULL::boolean AS "isError", NULL::text AS "output",
    NULL::text AS "childSessionId", NULL::text AS "useTimestamp", NULL::text AS "useName",
    "messageUuid", NULL::text AS "imageId", NULL::text AS "questionId", NULL::text AS "fileId",
    NULL::text AS "discussFirst", "synthetic"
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
    "cwd", NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM "uses"
  UNION ALL
  SELECT "results"."id", "results"."ord", 0, 'toolResult', NULL, NULL, NULL, "results"."timestamp",
    NULL, NULL, NULL, "results"."toolId", NULL, NULL, NULL, "results"."isError",
    left("results"."output", CASE WHEN "firstUses"."name" IN (${replyToolList})
      THEN ${REPLY_OUTPUT_MAX} ELSE ${TOOL_OUTPUT_MAX} END + $2::int + 1),
    "results"."childSessionId", "firstUses"."timestamp", "firstUses"."name", NULL, NULL,
    "results"."questionId", NULL, "results"."discussFirst", NULL
  FROM "results" LEFT JOIN "firstUses" ON "firstUses"."toolId" = "results"."toolId"
  UNION ALL
  SELECT "results"."id", "results"."ord", 1, 'image', NULL, NULL, NULL, "results"."timestamp",
    NULL, NULL, NULL, "results"."toolId", NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    "results"."imageId", NULL, NULL, NULL, NULL
  FROM "results" JOIN "firstUses" ON "firstUses"."toolId" = "results"."toolId"
  WHERE "results"."imageId" IS NOT NULL AND "firstUses"."name" = '${SHARE_IMAGE_TOOL}'
  UNION ALL
  SELECT "results"."id", "results"."ord", 1, 'file', NULL, NULL, NULL, "results"."timestamp",
    NULL, NULL, NULL, "results"."toolId", NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    NULL, NULL, "results"."fileId", NULL, NULL
  FROM "results" JOIN "firstUses" ON "firstUses"."toolId" = "results"."toolId"
  WHERE "results"."fileId" IS NOT NULL AND "firstUses"."name" = '${SHARE_FILE_TOOL}'
  UNION ALL
  SELECT "id", "ord", 0, 'thinking', NULL, NULL, jsonb_build_array("thinking"), "timestamp",
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM "blocks"
  WHERE "type" = 'assistant' AND "kind" = 'thinking'
    AND trim(COALESCE("thinking", '')) <> ''
)`;
