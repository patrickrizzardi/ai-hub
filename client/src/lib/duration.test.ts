import { expect, test } from 'bun:test';

import { formatAgo, formatClockTime, formatElapsed, formatUsdMicros } from './duration';

// Bug: a clock that is a second behind the server shows "-1:-1", or 59.9 s rounds up to "0:60". Tier: High (formatter on every running agent's clock).
test.each<[number, string]>([
  [-5_000, '0:00'],
  [0, '0:00'],
  [8_000, '0:08'],
  [59_999, '0:59'],
  [221_000, '3:41'],
  [3_725_000, '1:02:05'],
])('formatElapsed(%p) is %s', (ms, shown) => {
  expect(formatElapsed(ms)).toBe(shown);
});

// Bug: a session that just ran reads "0m ago", or a day-old one reads "24h ago". Tier: High (formatter).
test.each<[number, string]>([
  [10_000, 'just now'],
  [44_000, 'just now'],
  [300_000, '5m ago'],
  [3 * 3_600_000, '3h ago'],
  [47 * 3_600_000, '2d ago'],
])('formatAgo(%p) is %s', (ms, shown) => {
  expect(formatAgo(ms)).toBe(shown);
});

// Bug: a turn that cost a fraction of a cent shows "$0.00", which reads as free. Tier: High (formatter of money).
test.each<[number, string]>([
  [0, '$0.00'],
  [3_000, '$0.003'],
  [420_000, '$0.42'],
  [1_420_000, '$1.42'],
])('formatUsdMicros(%p) is %s', (micros, shown) => {
  expect(formatUsdMicros(micros)).toBe(shown);
});

test.each<[number, boolean, string]>([
  [new Date(2026, 11, 30, 0, 5, 9).getTime(), false, '00:05'],
  [new Date(2026, 11, 30, 14, 2, 41).getTime(), false, '14:02'],
  [new Date(2026, 11, 30, 14, 2, 41).getTime(), true, '14:02:41'],
  [new Date(2026, 11, 30, 23, 59, 0).getTime(), true, '23:59:00'],
])(
  'High: a clock time drops its zero padding or its seconds (%d, seconds %p -> %s)',
  (ms, withSeconds, expected) => {
    expect(formatClockTime(ms, withSeconds)).toBe(expected);
  },
);
