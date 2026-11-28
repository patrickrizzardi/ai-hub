import { describe, expect, test } from 'bun:test';
import type { TextEdit } from '../validation/TextEdit';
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

describe('applyTextEdits', () => {
  test.each([
    [
      'one match is replaced',
      '<p>a</p><p>b</p>',
      [edit('<p>a</p>', '<h1>a</h1>')],
      '<h1>a</h1><p>b</p>',
    ],
    ['an empty newText deletes the match', 'ab', [edit('a', '')], 'b'],
    ['oldText is literal, not a pattern', 'a.c abc', [edit('a.c', 'X')], 'X abc'],
    ['replaceAll replaces every match', 'x-x-x', [edit('x', 'y', true)], 'y-y-y'],
    ['replaceAll with one match is fine', 'x-z', [edit('x', 'y', true)], 'y-z'],
    [
      'edits apply in order, each on the previous result',
      'a',
      [edit('a', 'b'), edit('b', 'c')],
      'c',
    ],
    ['a $ in newText is literal', 'a', [edit('a', '$&$1')], '$&$1'],
  ])('%s', (_name, text, edits, expected) => {
    expect(applyTextEdits(text, edits)).toEqual({ ok: true, value: expected });
  });

  test.each([
    ['zero matches', 'abc', [edit('zzz', 'y')], 0, 0],
    ['zero matches with replaceAll', 'abc', [edit('zzz', 'y', true)], 0, 0],
    ['several matches without replaceAll', 'x x', [edit('x', 'y')], 0, 2],
    ['overlapping matches are ambiguous', 'aaa', [edit('aa', 'b')], 0, 2],
    [
      'an edit that needs a text an earlier edit removed',
      'a',
      [edit('a', 'b'), edit('a', 'c')],
      1,
      0,
    ],
    ['the first refused edit is the one named', 'a b', [edit('a', 'x'), edit('nope', 'y')], 1, 0],
  ])('%s is refused with the edit index and match count', (_name, text, edits, index, matches) => {
    expect(applyTextEdits(text, edits)).toEqual({ ok: false, refusal: { index, matches } });
  });
});
