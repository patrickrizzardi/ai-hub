import { expect, test } from 'bun:test';

import fc from 'fast-check';

import { assertProperty } from '@shared/utils/assertProperty';

import { wordDiff } from './wordDiff';

/** A side as text, its changed runs in brackets: "You [now] review". */
const marked = (segments: ReadonlyArray<{ text: string; changed: boolean }>): string =>
  segments.map(({ text, changed }) => (changed ? `[${text}]` : text)).join('');

const sides = (before: string, after: string): [string, string] | null => {
  const words = wordDiff(before, after);
  return words === null ? null : [marked(words.before), marked(words.after)];
};

const long = Array.from({ length: 400 }, (_, index) => `w${index}`).join(' ');

// Bug, one row each: an identical or one-sided pair marked; a changed word split into letters or
// its neighbours marked with it; a case change (qa to QA) not marked; punctuation fused into the
// word next to it; an edit left unmarked because its punctuation counted as words; an unrelated
// replacement marked word by word as noise; a very long line building
// a table the size of a page instead of falling back to no marks. Tier: High (pure function behind
// what the owner reads before approving).
const rows: Array<[string, string, string, [string, string] | null]> = [
  [
    'one word changed',
    'Report each finding with the file.',
    'Report each finding with the line.',
    ['Report each finding with the [file].', 'Report each finding with the [line].'],
  ],
  [
    'words added in a run',
    'Report findings only.',
    'Report findings only, most serious first.',
    ['Report findings only.', 'Report findings only[, most serious first].'],
  ],
  [
    'a clause as long as the line appended, punctuation in it',
    'Checks documentation against the code it describes',
    "Checks documentation against the code it describes and runs the repo's link checker",
    [
      'Checks documentation against the code it describes',
      "Checks documentation against the code it describes [and runs the repo's link checker]",
    ],
  ],
  ['a case change', 'qa', 'QA', ['[qa]', '[QA]']],
  [
    'punctuation alone',
    'Do not rewrite the doc.',
    'Do not rewrite the doc!',
    ['Do not rewrite the doc[.]', 'Do not rewrite the doc[!]'],
  ],
  [
    'an unrelated replacement',
    "Search the web when a claim depends on a library's behaviour.",
    "Run the repo's link checker with Bash and report every broken link.",
    null,
  ],
  // the two share all but one word, so only the cap can leave it unmarked
  ['a line past the cap', long, `${long} more`, null],
];

const lineText = fc
  .array(fc.constantFrom('alpha', 'Beta', 'gamma', 'qa', 'QA', '.', ',', '!', "'s", ' ', '  '), {
    maxLength: 12,
  })
  .map((tokens) => tokens.join(''));

const noSpace = (text: string): string => text.replace(/\s+/g, '');
const keptText = (segments: ReadonlyArray<{ text: string; changed: boolean }>): string =>
  noSpace(
    segments
      .filter((segment) => !segment.changed)
      .map(({ text }) => text)
      .join(''),
  );

// Bug: a word diff that loses or invents text on either side, marks as kept a word that differs between
// the two lines, leaves empty or unmerged runs, or marks an identical or blank pair. Tier: High.
test('High: a word diff that changes either line’s text, keeps a word the other side lacks, or marks an identical or blank pair', () => {
  assertProperty(
    fc.property(lineText, lineText, (before, after) => {
      const words = wordDiff(before, after);
      if (before === after || before.trim() === '' || after.trim() === '') return words === null;
      if (words === null) return true;
      const runsAlternate = (segments: ReadonlyArray<{ text: string; changed: boolean }>) =>
        segments.every(
          (segment, index) =>
            segment.text !== '' && segment.changed !== segments[index - 1]?.changed,
        );
      return (
        words.before.map(({ text }) => text).join('') === before &&
        words.after.map(({ text }) => text).join('') === after &&
        keptText(words.before) === keptText(words.after) &&
        runsAlternate(words.before) &&
        runsAlternate(words.after)
      );
    }),
  );
});

test.each(rows)('%s', (_what, before, after, expected) => {
  expect(sides(before, after)).toEqual(expected);
});
