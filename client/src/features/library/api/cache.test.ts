import { expect, test } from 'bun:test';

import { upsertLatestRow } from './cache';

interface Row {
  readonly id: number;
  readonly status: string;
  readonly updatedAt: string;
}

const at = (second: number): string => `2026-11-03T12:00:${String(second).padStart(2, '0')}.000Z`;
const row = (id: number, status: string, second: number): Row => ({
  id,
  status,
  updatedAt: at(second),
});

// High tier (data integrity). Catches: a save's response that lands after the push for the same
// row (a project's 'cloning' POST answer after its clone's 'failed' push) putting the older row
// back, so the page shows 'cloning' until a reload.
test.each<[string, ReadonlyArray<Row>, Row, ReadonlyArray<Row>]>([
  [
    'a response older than the pushed row is dropped',
    [row(1, 'failed', 5)],
    row(1, 'cloning', 1),
    [row(1, 'failed', 5)],
  ],
  [
    'a push later than the cached response replaces it',
    [row(1, 'cloning', 1)],
    row(1, 'ready', 5),
    [row(1, 'ready', 5)],
  ],
  [
    'an equal time replaces (a count measured after a save keeps its updatedAt)',
    [row(1, 'counting', 3)],
    row(1, 'counted', 3),
    [row(1, 'counted', 3)],
  ],
  [
    'a row of another id is added, whatever its time',
    [row(1, 'failed', 5)],
    row(2, 'cloning', 1),
    [row(1, 'failed', 5), row(2, 'cloning', 1)],
  ],
])('%s', (_name, list, incoming, expected) => {
  expect(upsertLatestRow(list, incoming)).toEqual([...expected]);
});
