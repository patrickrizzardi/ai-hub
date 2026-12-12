import * as v from 'valibot';
import { QUESTION_META } from '../claude/toolEvents';

export const QUESTION_RESULTS_SQL = `CASE WHEN "type" = 'user'
    AND "payload"->'mcpMeta'->'_meta'->>'${QUESTION_META}' IS NOT NULL
    AND jsonb_typeof("payload"->'message'->'content') = 'array'
    THEN jsonb_path_query_array("payload"->'message'->'content', '$[*] ? (@.type == "tool_result")')
  END`;

const ResultSchema = v.object({
  content: v.union([
    v.string(),
    v.array(v.object({ type: v.string(), text: v.optional(v.string()) })),
  ]),
  is_error: v.optional(v.boolean()),
});

export const answerTextOf = (result: unknown): string | null => {
  const parsed = v.safeParse(ResultSchema, result);
  if (!parsed.success || parsed.output.is_error === true) return null;
  const { content } = parsed.output;
  const text =
    typeof content === 'string'
      ? content
      : content
          .flatMap((part) => (part.type === 'text' && part.text !== undefined ? [part.text] : []))
          .join('\n');
  return text.trim() === '' ? null : text;
};
