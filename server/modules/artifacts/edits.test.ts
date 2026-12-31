import { describe, expect, test } from 'bun:test';
import { ARTIFACT_CONTENT_MAX_BYTES } from '../../../shared/validation/Artifact';
import type { TextEdit } from '../../../shared/validation/TextEdit';
import { applyFrameEdits } from './edits';

/*
 * applyFrameEdits (edits.ts) wraps the shared text transform (shared/utils/textEdits.test.ts) with
 * the artifact's rules.
 */

const FRAME = '11111111-1111-4111-8111-111111111111';
const edit = (oldText: string, newText: string, replaceAll = false): TextEdit => ({
  oldText,
  newText,
  replaceAll,
});
const apply = (content: string, edits: Array<TextEdit>) =>
  applyFrameEdits(FRAME, content, edits, 'update.0.edits');

describe('applyFrameEdits', () => {
  test('High: a good edit answers the new content', () => {
    expect(apply('<p>a</p>', [edit('a', 'b')])).toEqual({ ok: true, value: '<p>b</p>' });
  });

  test.each([
    ['zero matches', 'abc', [edit('zzz', 'y')], 'matched 0 times'],
    ['several matches without replaceAll', 'x x', [edit('x', 'y')], 'matched 2 times'],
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
  ])(
    'High: %s is refused naming the frame (bug: a result stored empty or over 2 MB, or a refusal that does not name the frame and the edit)',
    (_name, content, edits, message) => {
      const result = apply(content, edits);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.kind).toBe('invalid');
      const [issue] = result.error.issues;
      expect(issue?.message).toContain(FRAME);
      expect(issue?.message).toContain(message);
    },
  );

  test('High: a refused edit names its position in the list (bug: a refusal that does not name the frame and the edit)', () => {
    const result = apply('a b', [edit('a', 'x'), edit('nope', 'y')]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.issues[0]?.path).toBe('update.0.edits.1.oldText');
      expect(result.error.issues[0]?.message).toContain('edit 1');
    }
  });
});
