import { expect, test } from 'bun:test';

import { newestBy, newestOf, nextSort, sortRows } from './sort';

// Bug: "1.9k" compared as text sorts below "980" and the biggest row lands in the wrong place. Tier: High (pure ordering logic).
test('number columns order by value, text columns alphabetically, and unreadable cells stay last', () => {
  const cells = ['980', '1.9k', '2.4M', '—', '12'];
  const high = sortRows(cells, (cell) => cell, 'number', 'desc');
  expect(high).toEqual(['2.4M', '1.9k', '980', '12', '—']);
  const low = sortRows(cells, (cell) => cell, 'number', 'asc');
  expect(low).toEqual(['12', '980', '1.9k', '2.4M', '—']);
  expect(sortRows(['b', 'C', 'a'], (cell) => cell, 'text', 'asc')).toEqual(['a', 'b', 'C']);
});

// Bug: a new numeric column opening low to high, or a click on the active column not reversing it. Tier: High.
test('a new column starts in its natural order and a second click reverses it', () => {
  const tokens = nextSort(null, 'tokens', 'number');
  expect(tokens).toEqual({ key: 'tokens', direction: 'desc' });
  expect(nextSort(tokens, 'tokens', 'number')).toEqual({ key: 'tokens', direction: 'asc' });
  expect(nextSort(tokens, 'name', 'text')).toEqual({ key: 'name', direction: 'asc' });
});

test('High: a newest-first comparator losing the later-id tie-break, or adding one where a list never had it, reorders rows that share a time: newest first orders by parsed time, ties by later id unless idTie is off, and newestOf keeps the first of equal times', () => {
  const rows = [
    { id: 1, at: '2026-01-01T00:00:00Z' },
    { id: 2, at: '2026-01-02T00:00:00Z' },
    { id: 3, at: '2026-01-02T01:00:00+01:00' },
    { id: 4, at: '2026-01-03T00:00:00Z' },
  ];
  const ids = (list: ReadonlyArray<{ readonly id: number }>) => list.map((row) => row.id);
  const timeOf = (row: { readonly id: number; readonly at: string }) => row.at;
  expect(ids([...rows].sort(newestBy(timeOf)))).toEqual([4, 3, 2, 1]);
  expect(ids([...rows].sort(newestBy(timeOf, { idTie: false })))).toEqual([4, 2, 3, 1]);
  expect(newestOf(rows.slice(1, 3), timeOf)?.id).toBe(2);
  expect(newestOf([], timeOf)).toBeUndefined();
});
