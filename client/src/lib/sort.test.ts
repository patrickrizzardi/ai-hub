import { expect, test } from 'bun:test';

import { nextSort, sortRows } from './sort';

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
