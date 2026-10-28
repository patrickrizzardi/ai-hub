import { describe, expect, test } from 'bun:test';
import { normalizeMarkdown } from './libraryText';

// High tier (data integrity). Bug caught: normalization that is not idempotent, or that edits code
// inside a fence, stores text whose token count drifts or whose code is silently changed.
const cases: Array<[name: string, input: string, expected: string]> = [
  ['CRLF and CR become LF', 'a\r\nb\rc', 'a\nb\nc'],
  ['whitespace-only lines are empty and runs shrink to one', 'a\n  \n\t\n\n\nb', 'a\n\nb'],
  ['empty lines are dropped from both ends', '\n \n# T\n\ntext\n\n  \n', '# T\n\ntext'],
  ['two trailing spaces (a line break) stay on a text line', 'a  \nb', 'a  \nb'],
  [
    'a backtick fence keeps its blank lines and trailing spaces',
    'x\n```\n\n\ncode  \n  \n```\ny',
    'x\n```\n\n\ncode  \n  \n```\ny',
  ],
  ['a tilde fence closes only on tildes', '~~~\n```\n\n\n~~~\n\n\nz', '~~~\n```\n\n\n~~~\n\nz'],
  [
    'a longer closing fence closes a shorter opening one',
    '```\na\n\n\n`````\n\n\nb',
    '```\na\n\n\n`````\n\nb',
  ],
  ['an unclosed fence loses only its trailing empty lines', '```\ncode\n\n\n', '```\ncode'],
  ['only whitespace becomes empty', ' \n\t\r\n ', ''],
];

describe('normalizeMarkdown', () => {
  test.each(cases)('%s', (_name, input, expected) => {
    expect(normalizeMarkdown(input)).toBe(expected);
  });

  test('is idempotent on every case, input and output alike', () => {
    for (const [, input, expected] of cases) {
      expect(normalizeMarkdown(normalizeMarkdown(input))).toBe(normalizeMarkdown(input));
      expect(normalizeMarkdown(expected)).toBe(expected);
    }
  });
});
