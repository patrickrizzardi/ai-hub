import { expect, test } from 'bun:test';

import { reasonPreview } from './reasonPreview';

// Bug: a markdown reason in a one-line place (a card on the board, a blocked note) shows its raw
// `**`, `-` and `1.` marks, so the line reads as noise. Tier: High (a formatter in frontend code).
test.each([
  [
    'a plain question is left as written',
    'Order the quiet fan for $34?',
    'Order the quiet fan for $34?',
  ],
  ['no reason is empty', null, ''],
  [
    'bold lead-ins and bullets lose their marks and join with a dot',
    '**Unknowns (R6)** — none. The planner searched:\n\n- **docs** — research/ grep\n- **code** — callers',
    'Unknowns (R6) — none. The planner searched: · docs — research/ grep · code — callers',
  ],
  ['numbered items lose their numbers', '1. First\n2. Second', 'First · Second'],
  [
    'a link keeps its words and drops its address',
    'See [the plan](https://x.test/p) now',
    'See the plan now',
  ],
  [
    'a snake_case word and a price keep their marks',
    'Set max_retries to 3 for $34 * 2',
    'Set max_retries to 3 for $34 * 2',
  ],
])('%s', (_name, input, expected) => {
  expect(reasonPreview(input)).toBe(expected);
});
