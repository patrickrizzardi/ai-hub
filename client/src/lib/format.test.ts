import { expect, test } from 'bun:test';

import { mixedLabel } from './mixed';
import { formatTokenDelta, formatTokens } from './tokens';

// Bug: an unmeasured count shows as 0 (reads as free), or 2,000 shows a stray ".0". Tier: High (formatter).
test.each<[number | null, string]>([
  [null, '—'],
  [0, '0'],
  [612, '612'],
  [1000, '1k'],
  [1900, '1.9k'],
  [2000, '2k'],
  [12_840, '12.8k'],
  [240_000, '240k'],
])('formatTokens(%p) is %s', (count, shown) => {
  expect(formatTokens(count)).toBe(shown);
});

// Bug: a loss reads as a gain in the review, or no change shows a sign. Tier: High (formatter).
test.each<[number, string]>([
  [270, '+270'],
  [-1200, '−1.2k'],
  [0, '0'],
])('formatTokenDelta(%p) is %s', (count, shown) => {
  expect(formatTokenDelta(count)).toBe(shown);
});

// Bug: a selection that all share one value is labelled mixed, or the counts come out in a misleading order. Tier: High (formatter).
test.each<[Array<string>, string | null]>([
  [[], null],
  [['opus', 'opus'], null],
  [['sonnet', 'opus', 'opus'], 'mixed: opus ×2, sonnet ×1'],
  [['high', 'low'], 'mixed: high ×1, low ×1'],
])('mixedLabel(%p) is %p', (values, label) => {
  expect(mixedLabel(values)).toBe(label);
});
