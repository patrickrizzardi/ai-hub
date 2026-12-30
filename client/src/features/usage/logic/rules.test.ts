import type { PickerCapChange, UsagePicker } from '@shared/validation/UsagePicker';
import type { UsageRange } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import { sortTableRows } from './tableColumns';
import {
  agentColumns,
  agentRows,
  capMarkers,
  DELETED_AGENT_KEY,
  DELETED_AGENT_NAME,
  pickerColumns,
  rangeStatement,
} from './rules';

const change = (bucket: number, fromMs: number, toMs: number): PickerCapChange => ({
  at: '2026-11-10T09:00:00.000Z',
  fromMs,
  toMs,
  bucket,
});

test.each<[string, ReadonlyArray<PickerCapChange>, number, Array<[number, string]>]>([
  ['no change', [], 7, []],
  ['one change', [change(2, 2_500, 4_000)], 7, [[2, 'Cap 2.5 s → 4.0 s']]],
  [
    'two changes in a bucket that follow on',
    [change(3, 2_500, 4_000), change(3, 4_000, 3_000)],
    7,
    [[3, 'Cap 2.5 s → 4.0 s → 3.0 s']],
  ],
  [
    'two changes in a bucket that do not follow on',
    [change(3, 2_500, 4_000), change(3, 2_500, 4_000)],
    7,
    [[3, 'Cap 2.5 s → 4.0 s, 2.5 s → 4.0 s']],
  ],
  [
    'changes in two buckets, listed out of order',
    [change(5, 4_000, 3_000), change(1, 2_500, 4_000)],
    7,
    [
      [1, 'Cap 2.5 s → 4.0 s'],
      [5, 'Cap 4.0 s → 3.0 s'],
    ],
  ],
  [
    'a bucket the chart does not have',
    [change(7, 2_500, 4_000), change(-1, 2_500, 4_000), change(1.5, 2_500, 4_000)],
    7,
    [],
  ],
])(
  'High: cap markers for %s (bug: the cap change is drawn from a hard-coded date, in the wrong bucket, or two changes in one bucket draw two labels on top of each other; a change naming a bucket the chart does not have draws a line off the chart)',
  (_what, changes, buckets, expected) => {
    expect(capMarkers(changes, buckets).map((marker) => [marker.index, marker.label])).toEqual(
      expected,
    );
  },
);

const picker = (over: Partial<UsagePicker>): UsagePicker =>
  ({ buckets: [], capChanges: [], size: 'day', ...over }) as UsagePicker;

test('High: the column of the bucket a cap changed in says so in its tooltip, and the others do not (bug: the cap change shows on the chart only as a line, which a screen reader and the keyboard never reach)', () => {
  const columns = pickerColumns(
    picker({
      buckets: [
        {
          from: '2026-11-09T00:00:00.000Z',
          to: '2026-11-10T00:00:00.000Z',
          answered: 3,
          timedOut: 1,
          errored: 0,
        },
        {
          from: '2026-11-10T00:00:00.000Z',
          to: '2026-11-11T00:00:00.000Z',
          answered: 5,
          timedOut: 0,
          errored: 0,
        },
      ],
      capChanges: [change(1, 2_500, 4_000)],
    }),
    'UTC',
  );
  expect(columns[0]?.tip).toBe('Mon 9 Nov: 4 calls (answered 3, timed out 1)');
  expect(columns[1]?.tip).toBe('Tue 10 Nov: 5 calls; Cap 2.5 s → 4.0 s');
});

const range = (name: UsageRange['name'], from: string | null, to: string): UsageRange => ({
  name,
  from,
  to,
  previous: null,
});

test.each<[UsageRange, string, string]>([
  [
    range('week', '2026-11-09T00:00:00.000Z', '2026-11-13T15:00:00.000Z'),
    'UTC',
    'This week runs from Mon 9 Nov 00:00 until now.',
  ],
  [
    range('last', '2026-11-02T00:00:00.000Z', '2026-11-09T00:00:00.000Z'),
    'UTC',
    'Last week ran from Mon 2 Nov 00:00 to Mon 9 Nov 00:00.',
  ],
  [
    range('week', '2026-11-08T15:00:00.000Z', '2026-11-13T15:00:00.000Z'),
    'Asia/Tokyo',
    'This week runs from Mon 9 Nov 00:00 until now.',
  ],
  [
    range('all', null, '2026-11-13T15:00:00.000Z'),
    'UTC',
    'All time covers every call there has been.',
  ],
])(
  "High: the range statement for %# (bug: the tab says this week began on a day the server did not start it on, so a week anchored to an account's reset reads as the calendar week the tab promises)",
  (given, timeZone, expected) => {
    expect(rangeStatement(given, timeZone)).toBe(expected);
  },
);

test('High: the deleted agents keep a row and an agent’s token total is its average over its answered calls (bug: the calls of agents that have since been deleted are dropped from the per-agent table, so its rows stop adding up to the tiles, or a tokens total is shown for an agent that answered nothing)', () => {
  const data = {
    agents: [
      { id: 1, name: 'executor', answered: 4, tokens: { avg: 1_250, median: 1_000, p95: 2_000 } },
      { id: null, name: null, answered: 0, tokens: null },
    ],
  } as UsagePicker;
  const rows = agentRows(data);
  expect(rows.map((row) => [row.key, row.label])).toEqual([
    ['1', 'executor'],
    [DELETED_AGENT_KEY, DELETED_AGENT_NAME],
  ]);
  const total = agentColumns.find((column) => column.key === 'tokens_total');
  expect(rows.map((row) => total?.value(row))).toEqual([5_000, null]);
  expect(
    sortTableRows(rows, agentColumns, { key: 'tokens_total', direction: 'desc' }).map(
      (row) => row.key,
    ),
  ).toEqual(['1', DELETED_AGENT_KEY]);
});
