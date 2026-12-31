import { expect, test } from 'bun:test';

import { mixedLabel } from './mixed';
import { formatTokenDelta, formatTokens } from './tokens';

test.each<[number | null, string]>([
  [null, '—'],
  [0, '0'],
  [612, '612'],
  [1000, '1k'],
  [1900, '1.9k'],
  [2000, '2k'],
  [12_840, '12.8k'],
  [240_000, '240k'],
])(
  'High: formatTokens(%p) is %s (bug: an unmeasured count shows as 0 (reads as free), or 2,000 shows a stray ".0")',
  (count, shown) => {
    expect(formatTokens(count)).toBe(shown);
  },
);

test.each<[number, string]>([
  [270, '+270'],
  [-1200, '−1.2k'],
  [0, '0'],
])(
  'High: formatTokenDelta(%p) is %s (bug: a loss reads as a gain in the review, or no change shows a sign)',
  (count, shown) => {
    expect(formatTokenDelta(count)).toBe(shown);
  },
);

test.each<[Array<string>, string | null]>([
  [[], null],
  [['opus', 'opus'], null],
  [['sonnet', 'opus', 'opus'], 'mixed: opus ×2, sonnet ×1'],
  [['high', 'low'], 'mixed: high ×1, low ×1'],
])(
  'High: mixedLabel(%p) is %p (bug: a selection that all share one value is labelled mixed, or the counts come out in a misleading order)',
  (values, label) => {
    expect(mixedLabel(values)).toBe(label);
  },
);
