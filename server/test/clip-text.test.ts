import { describe, expect, test } from 'bun:test';
import { clipped, cutAfter } from '../modules/clipText';

describe('Low: clipped and cutAfter cut one character apart at the limit, and folding them together would change output', () => {
  test.each([
    { text: 'a'.repeat(300), expected: 'a'.repeat(300) },
    { text: 'a'.repeat(301), expected: `${'a'.repeat(299)}…` },
  ])(
    'clipped keeps the whole result within the limit ($text.length characters in)',
    ({ text, expected }) => {
      expect(clipped(text, 300)).toBe(expected);
    },
  );

  test.each([
    { text: 'a'.repeat(60), marker: '...', expected: 'a'.repeat(60) },
    { text: 'a'.repeat(61), marker: '...', expected: `${'a'.repeat(60)}...` },
    { text: 'a'.repeat(61), marker: undefined, expected: `${'a'.repeat(60)}…` },
  ])(
    'cutAfter keeps the limit then adds the marker ($text.length characters in)',
    ({ text, marker, expected }) => {
      expect(cutAfter(text, 60, marker)).toBe(expected);
    },
  );
});
