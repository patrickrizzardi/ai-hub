import { expect, test } from 'bun:test';

import type { Chip, DataColumn } from './tableColumns';
import {
  chipOf,
  columnShown,
  figureColumns,
  filterRows,
  formatCell,
  menuRows,
  shownCount,
  sortTableRows,
  visibleColumns,
} from './tableColumns';

interface Row {
  readonly name: string;
  readonly runs: number;
  readonly ttft: { avg: number; median: number; p95: number } | null;
}

const rows: ReadonlyArray<Row> = [
  { name: 'executor', runs: 14, ttft: { avg: 900, median: 800, p95: 2000 } },
  { name: 'code-reviewer', runs: 51, ttft: null },
  { name: 'security', runs: 7, ttft: { avg: 1500, median: 1400, p95: 4000 } },
];

const ttft = figureColumns<Row>({
  key: 'ttft',
  name: 'First token',
  spread: (row) => row.ttft,
  format: 'ms',
  on: ['median', 'p95'],
  tip: 'time to the first token of a result',
});

const runs: DataColumn<Row> = {
  key: 'runs',
  label: 'Runs',
  format: 'count',
  value: (row) => row.runs,
};
const name: DataColumn<Row> = {
  key: 'name',
  label: 'Agent',
  format: 'text',
  value: (row) => row.name,
};
const columns = [name, runs, ...ttft];

// Bug: the Columns menu shows a column the table hides at first, hides one it shows, or counts
// the name column among the ones to choose. Tier: High (variant selection).
test('a table shows the name, the columns on by default and the ones chosen on, and counts them', () => {
  expect(visibleColumns(columns, {}).map((column) => column.key)).toEqual([
    'name',
    'runs',
    'ttft_median',
    'ttft_p95',
  ]);
  const chosen = { ttft_avg: true, ttft_p95: false, name: false };
  expect(visibleColumns(columns, chosen).map((column) => column.key)).toEqual([
    'name',
    'runs',
    'ttft_avg',
    'ttft_median',
  ]);
  expect(shownCount(columns, {})).toEqual({ shown: 3, of: 4 });
  expect(columnShown({}, { key: 'x', label: 'X', defaultOn: false })).toBe(false);
});

// Bug: a figure's total, average, median and 95th percentile land on separate menu rows, or a
// figure with no total gets a box for one. Tier: High (variant selection).
test('the menu puts a figure’s variants on one row and a plain column on its own', () => {
  const menu = menuRows(columns);
  expect(menu.map((row) => row.name)).toEqual(['Runs', 'First token']);
  expect(menu[0]?.single?.key).toBe('runs');
  const variants = menu[1]?.variants ?? {};
  expect(Object.keys(variants)).toEqual(['avg', 'median', 'p95']);
  expect(variants.total).toBeUndefined();
});

test('a figure with a total gets a total column headed by its own name', () => {
  const withTotal = figureColumns<Row>({
    key: 'reqs',
    name: 'Requests/run',
    totalLabel: 'Requests',
    spread: (row) => row.ttft,
    total: (row) => row.runs,
    format: 'count',
    on: ['avg'],
    tip: 'API requests in one run',
  });
  expect(withTotal.map((column) => column.label)).toEqual([
    'Requests',
    'Requests/run avg',
    'Requests/run med',
    'Requests/run p95',
  ]);
  expect(withTotal[0]?.value(rows[0] as Row)).toBe(14);
  expect(withTotal[2]?.value(rows[1] as Row)).toBeNull();
  expect(withTotal.map((column) => columnShown({}, column))).toEqual([false, true, false, false]);
});

// Bug: a count's total reads with a decimal ("12.0 findings") because it takes the format of its
// average. Tier: High (formatter choice).
test('a figure shown with decimals totals as a whole number', () => {
  const found = figureColumns<Row>({
    key: 'finds',
    name: 'Findings',
    spread: (row) => row.ttft,
    total: (row) => row.runs,
    format: 'n1',
    on: ['total', 'avg'],
    tip: 'findings per task',
  });
  expect(found.map((column) => column.format)).toEqual(['count', 'n1', 'n1', 'n1']);
});

// Bug: a row with no figure sorts first when the column is reversed, text sorts as numbers, or a
// hidden column's sort is dropped. Tier: High (sort).
test.each<[string, 'asc' | 'desc', Array<string>]>([
  ['runs', 'desc', ['code-reviewer', 'executor', 'security']],
  ['runs', 'asc', ['security', 'executor', 'code-reviewer']],
  ['name', 'asc', ['code-reviewer', 'executor', 'security']],
  ['ttft_p95', 'desc', ['security', 'executor', 'code-reviewer']],
  ['ttft_p95', 'asc', ['executor', 'security', 'code-reviewer']],
  ['nothing', 'desc', ['executor', 'code-reviewer', 'security']],
])('sorting by %s %s', (key, direction, order) => {
  expect(sortTableRows(rows, columns, { key, direction }).map((row) => row.name)).toEqual(order);
});

const chips: ReadonlyArray<Chip<Row>> = [
  { id: 'all', label: 'All' },
  { id: 'busy', label: 'Busy', keeps: (row) => row.runs > 10 },
];

// Bug: the search ignores the chip (or the chip the search), matches case-sensitively, or an
// unknown chip id empties the table instead of meaning All. Tier: High (filter).
test.each<[string, string, Array<string>]>([
  ['all', '', ['executor', 'code-reviewer', 'security']],
  ['busy', '', ['executor', 'code-reviewer']],
  ['busy', ' REVIEW ', ['code-reviewer']],
  ['all', 'zzz', []],
  ['gone', '', ['executor', 'code-reviewer', 'security']],
])('chip %s with search %p keeps %p', (chip, query, kept) => {
  expect(
    filterRows(rows, chipOf(chips, chip), query, (row) => row.name).map((row) => row.name),
  ).toEqual(kept);
});

// Bug: a missing figure reads "0" or "NaN" instead of a dot, or a rate, token count or time reads
// in the wrong unit. Tier: High (formatter).
test.each<[Parameters<typeof formatCell>[0], number | string | null, string | null]>([
  ['count', null, null],
  ['count', Number.NaN, null],
  ['count', 1204.4, '1,204'],
  ['tokens', 48_000, '48k'],
  ['secs', 125, '2m 5s'],
  ['rate', 0.884, '88%'],
  ['ms', 1540, '1.5 s'],
  ['text', 'Cache expired', 'Cache expired'],
  ['n1', 2.54, '2.5'],
  ['n2', 0.5, '0.50'],
  ['signed', -3, '−3'],
  ['change', 0.126, '+13%'],
  ['hours', 3_600, '1.0h'],
  ['when', null, null],
  ['when', Date.parse('2026-11-13T09:15:00.000Z'), 'Today 09:15'],
  ['when', Date.parse('2026-11-12T23:30:00.000Z'), 'Yesterday 23:30'],
  ['when', Date.parse('2026-11-04T09:00:00.000Z'), 'Wed 4 Nov 09:00'],
])('formatCell(%s, %p) is %p', (format, value, shown) => {
  expect(
    formatCell(format, value, { timeZone: 'UTC', now: Date.parse('2026-11-13T15:00:00.000Z') }),
  ).toBe(shown);
});
