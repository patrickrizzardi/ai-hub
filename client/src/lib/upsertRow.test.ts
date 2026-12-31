import { expect, test } from 'bun:test';

import { upsertRow } from './upsertRow';

test('Low: a replaced row jumps to the end of a cached list instead of keeping its place', () => {
  const list = [
    { id: 1, name: 'one' },
    { id: 2, name: 'two' },
    { id: 3, name: 'three' },
  ];
  expect(upsertRow(list, { id: 2, name: 'changed' })).toEqual([
    { id: 1, name: 'one' },
    { id: 2, name: 'changed' },
    { id: 3, name: 'three' },
  ]);
  expect(upsertRow(list, { id: 4, name: 'four' }).map((row) => row.id)).toEqual([1, 2, 3, 4]);
});

test('Low: an upsert into a list not loaded yet leaves it unloaded', () => {
  expect(upsertRow(undefined, { id: 1 })).toBeUndefined();
});
