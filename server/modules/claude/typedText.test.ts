import { expect, test } from 'bun:test';
import { typedText } from './typedText';

/*
 * typedText reads the string a model is typing out of a tool call's input JSON cut at any point.
 * Tier: High (a parser). One test per cut point of the same kind of input, each catching a different
 * bug in what the page shows while a call is written: nothing where there is text, a field's name
 * where there is a value, raw escapes, a half escape or half a character at the edge, text from the
 * wrong place when strings nest.
 */
const cases: Array<[string, string, string | null]> = [
  ['no value has begun yet', '{"file_path":', null],
  ['a key being typed is never the answer', '{"file_path":"/a/b.ts","con', '/a/b.ts'],
  ['the value being typed', '{"file_path":"/a/b.ts","content":"line one\\nline', 'line one\nline'],
  ['the last finished value when the rest is not a string', '{"content":"x","all":true}', 'x'],
  ['escapes decoded', '{"content":"a \\"q\\" \\\\ \\u00e9 \\ud83d\\ude00"}', 'a "q" \\ é 😀'],
  ['a half escape at the cut is left off', '{"content":"ab\\u00', 'ab'],
  ['half a surrogate pair at the cut is left off', '{"content":"a\\ud83d', 'a'],
  [
    'a nested value, with braces, commas and quotes inside strings',
    '{"meta":{"k":"v,}\\""},"edits":[{"old_string":"a"},{"new_string":"b',
    'b',
  ],
];

test.each(cases)('%s', (_name, json, expected) => {
  expect(typedText(json)).toBe(expected);
});
