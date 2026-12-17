import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import type { TextEdit } from '../validation/TextEdit';
import { assertProperty } from './assertProperty';
import { applyTextEdits } from './textEdits';

/*
 * applyTextEdits is a text transform behind two tools' edits: High tier. Bug caught: an edit that
 * silently replaces the wrong text (first of several matches, a regex reading of oldText), one that
 * silently does nothing, or edits applied out of order.
 */

const edit = (oldText: string, newText: string, replaceAll = false): TextEdit => ({
  oldText,
  newText,
  replaceAll,
});

const SEGMENT_CHARACTERS = 'abc <>';
const OLD_TEXT_CHARACTERS = ['.', '*', '$', '&', '1', '\\', '(', 'x'];

const segment = fc.stringMatching(/^[abc <>]*$/);
const nonEmptySegment = fc.stringMatching(/^[abc <>]+$/);
const oldText = fc
  .array(fc.constantFrom(...OLD_TEXT_CHARACTERS), { minLength: 1, maxLength: 3 })
  .map((characters) => characters.join(''));
const newText = fc
  .array(fc.constantFrom(...OLD_TEXT_CHARACTERS, ...SEGMENT_CHARACTERS), { maxLength: 6 })
  .map((characters) => characters.join(''));

describe('applyTextEdits', () => {
  test('High: an edit that replaces the wrong match, reads oldText as a pattern or newText’s $ as a replacement token, drops the text around the match, or leaves a match behind', () => {
    assertProperty(
      fc.property(
        segment,
        fc.array(nonEmptySegment, { minLength: 1, maxLength: 5 }),
        segment,
        oldText,
        newText,
        (before, between, after, old, replacement) => {
          const once = applyTextEdits(`${before}${old}${after}`, [edit(old, replacement)]);
          const every = applyTextEdits(`${before}${old}${between.join(old)}${old}${after}`, [
            edit(old, replacement, true),
          ]);
          return (
            once.ok &&
            once.value === `${before}${replacement}${after}` &&
            every.ok &&
            every.value ===
              `${before}${replacement}${between.join(replacement)}${replacement}${after}`
          );
        },
      ),
    );
  });

  test('High: an edit that silently does nothing or replaces the first of several matches, or a refusal naming the wrong edit or match count', () => {
    assertProperty(
      fc.property(
        fc.array(nonEmptySegment, { minLength: 1, maxLength: 5 }),
        fc.nat(4),
        oldText,
        fc.boolean(),
        (pieces, validEdits, old, replaceAll) => {
          const copies = pieces.length - 1;
          const identities = Array.from({ length: validEdits }, () => edit('a', 'a', true));
          const result = applyTextEdits(`a${pieces.join(old)}`, [
            ...identities,
            edit(old, 'new', replaceAll),
          ]);
          const refused = copies === 0 || (copies > 1 && !replaceAll);
          return refused
            ? !result.ok && result.refusal.index === validEdits && result.refusal.matches === copies
            : result.ok;
        },
      ),
    );
  });

  test.each([
    [
      'edits apply in order, each on the previous result',
      'a',
      [edit('a', 'b'), edit('b', 'c')],
      'c',
    ],
  ])('%s', (_name, text, edits, expected) => {
    expect(applyTextEdits(text, edits)).toEqual({ ok: true, value: expected });
  });

  test.each([
    ['overlapping matches are ambiguous', 'aaa', [edit('aa', 'b')], 0, 2],
    [
      'an edit that needs a text an earlier edit removed',
      'a',
      [edit('a', 'b'), edit('a', 'c')],
      1,
      0,
    ],
  ])('%s is refused with the edit index and match count', (_name, text, edits, index, matches) => {
    expect(applyTextEdits(text, edits)).toEqual({ ok: false, refusal: { index, matches } });
  });
});
