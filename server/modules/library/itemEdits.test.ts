import { describe, expect, test } from 'bun:test';
import { resolveItemEdits } from './itemEdits';
import { textVersion } from './itemText';
import type { EditsGiven } from './itemEdits';

const TEXT = ['alpha', 'beta', 'beta', 'gamma'].join('\n');

const given = (overrides: Partial<EditsGiven>): EditsGiven => ({
  kind: 'runbook',
  text: TEXT,
  whose: 'the runbook',
  readWith: 'read_runbook',
  wholeText: undefined,
  version: textVersion(TEXT),
  edits: [{ oldText: 'alpha', newText: 'ALPHA' }],
  ...overrides,
});

describe('edits of an item’s long text', () => {
  test.each([
    {
      name: 'one edit replaces its single match',
      edits: [{ oldText: 'alpha', newText: 'ALPHA' }],
      expected: ['ALPHA', 'beta', 'beta', 'gamma'].join('\n'),
    },
    {
      name: 'edits apply in order, each to the result of the one before',
      edits: [
        { oldText: 'gamma', newText: 'delta' },
        { oldText: 'delta', newText: 'DELTA' },
      ],
      expected: ['alpha', 'beta', 'beta', 'DELTA'].join('\n'),
    },
    {
      name: 'replaceAll replaces every match, an empty newText deletes',
      edits: [{ oldText: 'beta\n', newText: '', replaceAll: true }],
      expected: ['alpha', 'gamma'].join('\n'),
    },
  ])(
    'High: wrong text made from edits: $name (bug: edits that apply wrongly corrupt a runbook or an agent definition the owner then approves)',
    ({ edits, expected }) => {
      expect(resolveItemEdits(given({ edits }))).toEqual({ ok: true, text: expected });
    },
  );

  test.each([
    {
      name: 'the whole text given too',
      overrides: { wholeText: 'replacement' },
      says: 'Give content or edits, not both',
    },
    {
      name: 'a version that is not the text’s now',
      overrides: { version: 'stale' },
      says: `your edits are of version stale, and it is now version ${textVersion(TEXT)}. Read it again (read_runbook)`,
    },
    {
      name: 'an edit that matches nowhere names its position and count',
      overrides: {
        edits: [
          { oldText: 'alpha', newText: 'A' },
          { oldText: 'missing', newText: 'x' },
        ],
      },
      says: 'edits.1.oldText: oldText matched 0 times in the content of the runbook',
    },
    {
      name: 'an edit that matches twice without replaceAll names its count',
      overrides: { edits: [{ oldText: 'beta', newText: 'B' }] },
      says: 'edits.0.oldText: oldText matched 2 times, not once',
    },
    {
      name: 'an empty edit list',
      overrides: { edits: [] },
      says: 'edits: Give at least one edit',
    },
    {
      name: 'an edit with an empty oldText',
      overrides: { edits: [{ oldText: '', newText: 'x' }] },
      says: 'oldText cannot be empty',
    },
  ])(
    'High: refused call applied or unexplained: $name (bug: a refused call that is applied anyway, or refused without naming what to fix, leaves the agent to guess and the owner reviewing text nobody meant)',
    ({ overrides, says }) => {
      const resolved = resolveItemEdits(given(overrides));
      expect(resolved.ok).toBe(false);
      expect(resolved.ok ? '' : resolved.message).toContain(says);
    },
  );
});
