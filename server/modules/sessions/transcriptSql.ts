import { LABEL_FIELD_MAX, LABEL_FIELDS } from '../claude/toolEvents';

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
export const storedCte = (where = 'true'): string => `"stored" AS MATERIALIZED (
  SELECT "id", "type", "fromSessionId", "payload",
    COALESCE("payload"->>'timestamp',
      to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS "timestamp"
  FROM (
    SELECT "id", "createdAt", "type", "fromSessionId", ${NUL_FREE_JSONB} AS "payload"
    FROM "sessionMessages"
    WHERE "sessionId" = $1 AND "subpath" = '' AND "type" IN ('user', 'assistant', 'attachment')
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
export const ORDERED_BLOCKS_PATH =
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
