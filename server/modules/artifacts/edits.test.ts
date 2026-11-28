import { describe, expect, test } from 'bun:test';
import { ARTIFACT_CONTENT_MAX_BYTES } from '../../../shared/validation/Artifact';
import type { ArtifactEdit } from '../../../shared/validation/Artifact';
import { applyFrameEdits } from './edits';

/*
 * applyFrameEdits (edits.ts) is a text transform and validator: High tier. Bug caught: an edit that
 * silently replaces the wrong text (first of several matches, a regex reading of oldText), one that
 * silently does nothing, edits applied out of order, or a result stored empty or over 2 MB.
 */

const FRAME = '11111111-1111-4111-8111-111111111111';
const edit = (oldText: string, newText: string, replaceAll = false): ArtifactEdit => ({
  oldText,
  newText,
  replaceAll,
});
const apply = (content: string, edits: Array<ArtifactEdit>) =>
  applyFrameEdits(FRAME, content, edits, 'update.0.edits');

describe('applyFrameEdits', () => {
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
  ])('%s', (_name, content, edits, expected) => {
    expect(apply(content, edits)).toEqual({ ok: true, value: expected });
  });

  test.each([
    ['zero matches', 'abc', [edit('zzz', 'y')], 'matched 0 times'],
    ['zero matches with replaceAll', 'abc', [edit('zzz', 'y', true)], 'matched 0 times'],
    ['several matches without replaceAll', 'x x', [edit('x', 'y')], 'matched 2 times'],
    ['overlapping matches are ambiguous', 'aaa', [edit('aa', 'b')], 'matched 2 times'],
    [
      'an edit that needs a text an earlier edit removed',
      'a',
      [edit('a', 'b'), edit('a', 'c')],
      'edit 1: oldText matched 0',
    ],
    ['a result that is empty after trim', 'abc', [edit('abc', '  \n')], 'content cannot be empty'],
    [
      'a result over 2 MB',
      'a',
      [edit('a', 'b'.repeat(ARTIFACT_CONTENT_MAX_BYTES + 1))],
      'at most 2 MB',
    ],
  ])('%s is refused naming the frame', (_name, content, edits, message) => {
    const result = apply(content, edits);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('invalid');
    const [issue] = result.error.issues;
    expect(issue?.message).toContain(FRAME);
    expect(issue?.message).toContain(message);
  });

  test('the content stays exactly as it was when one edit in the list is refused', () => {
    const result = apply('a b', [edit('a', 'x'), edit('nope', 'y')]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.issues[0]?.path).toBe('update.0.edits.1.oldText');
      expect(result.error.issues[0]?.message).toContain('edit 1');
    }
  });
});
