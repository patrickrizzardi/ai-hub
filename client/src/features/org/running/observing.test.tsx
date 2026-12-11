import { expect, test } from 'bun:test';

import { observingText } from './observing';

test('the observer Via names up to three watched agents, then counts the rest [Low] catches the Via row of an observer session listing every watched agent, or none when names are unknown, instead of the frame\'s three names, "and N more", and "this tree"', () => {
  expect(observingText([])).toBe('this tree');
  expect(observingText(['Director of Engineering', 'Backend Engineer'])).toBe(
    'Director of Engineering, Backend Engineer',
  );
  expect(observingText(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C and 2 more');
});
