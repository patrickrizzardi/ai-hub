const REMINDER =
  /<system-reminder>\s*The user sent a new message while you were working:\n([\s\S]*?)\n\s*(?:IMPORTANT: [^\n]*\n\s*)?<\/system-reminder>/g;

export const TOOL_RESULT_REMINDERS_SQL = `CASE WHEN "type" = 'user' AND jsonb_typeof("payload"->'message'->'content') = 'array'
  THEN jsonb_path_query_array("payload"->'message'->'content',
      '$[*] ? (@.type == "tool_result").content ? (@ like_regex "<system-reminder>[[:space:]]*The user sent a new message while you were working")')
    || jsonb_path_query_array("payload"->'message'->'content',
      '$[*] ? (@.type == "tool_result").content[*] ? (@.type == "text").text ? (@ like_regex "<system-reminder>[[:space:]]*The user sent a new message while you were working")')
END`;

export const ownerWordsInReminders = (texts: ReadonlyArray<unknown>): Array<string> =>
  texts.flatMap((text) =>
    typeof text === 'string'
      ? [...text.matchAll(REMINDER)].flatMap((match) => {
          const words = (match[1] ?? '').trim();
          return words === '' ? [] : [words];
        })
      : [],
  );
