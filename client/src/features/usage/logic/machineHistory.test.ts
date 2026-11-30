import type { ResourceHistory, ResourceSeries } from '@shared/validation/ResourceUsage';
import { expect, test } from 'bun:test';

import {
  axisStep,
  buildStack,
  gapRuns,
  historyWindow,
  peakBucket,
  readoutAt,
  stepBucket,
} from './machineHistory';

const GIB = 1024 ** 3;
const MINUTE = 60_000;
const START = Date.parse('2026-11-30T10:00:00.000Z');

const series = (
  id: string,
  kind: 'session' | 'service',
  memoryGb: Array<number | null>,
  over: Partial<ResourceSeries> = {},
): ResourceSeries => ({
  kind,
  id,
  title: kind === 'session' ? id : null,
  agentName: kind === 'session' ? 'builder' : null,
  service: kind === 'service' ? 'postgres' : null,
  version: kind === 'service' ? '16' : null,
  cpuCores: memoryGb.map((one) => (one === null ? null : one / 10)),
  memoryBytes: memoryGb.map((one) => (one === null ? null : one * GIB)),
  memoryPeakBytes: memoryGb.map((one) => (one === null ? null : one * GIB)),
  ...over,
});

// five minutes; the third has no reading at all (the hub was down), the fourth is a quiet minute
const history = (extra: Array<ResourceSeries> = []): ResourceHistory => ({
  from: new Date(START).toISOString(),
  to: new Date(START + 5 * MINUTE).toISOString(),
  stepMs: MINUTE,
  times: [0, 1, 2, 3, 4].map((minute) => START + minute * MINUTE),
  machine: {
    cores: 16,
    memoryTotalBytes: 64 * GIB,
    cpuCores: [4, 8, null, 1, 2],
    memoryUsedBytes: [20, 60, null, 10, 12].map((one) => (one === null ? null : one * GIB)),
  },
  series: [
    series('cart', 'session', [10, 12, null, 0, 1]),
    series('pg', 'service', [2, 2, null, 0, 0]),
    ...extra,
  ],
  otherProjects: [
    {
      projectId: 2,
      projectName: 'ai-hub',
      cpuCores: [1, 1, null, 0, 0],
      memoryBytes: [5, 21, null, 0, 0].map((one) => (one === null ? null : one * GIB)),
    },
  ],
});

// Bug: a minute the hub took no reading (null) is drawn as a quiet minute (0), joined by a line,
// so a day the hub was down reads as "nothing ran". Tier: High (gaps are the contract).
test('a bucket with no reading is a gap and a bucket of zeros is a reading', () => {
  const stack = buildStack(history(), 'memory');
  expect(stack.gaps).toEqual([false, false, true, false, false]);
  expect(gapRuns(stack)).toEqual([{ first: 2, last: 2 }]);
  expect(stack.totals).toEqual([12, 14, null, 0, 1]);
  expect(stack.machine[2]).toBeNull();
  expect(readoutAt(stack, 2)).toBeNull();
  expect(readoutAt(stack, 3)?.total).toBe(0);
});

// Bug: the areas stack in the wrong order or the machine line is read in another unit than the
// areas, so the line does not read against them.
test('memory stacks services under sessions in GB, and the machine line shares the unit', () => {
  const stack = buildStack(history(), 'memory');
  expect(stack.unit).toBe('GB');
  expect(stack.groups.map((group) => group.label)).toEqual(['Postgres', 'cart · builder']);
  expect(stack.machine).toEqual([20, 60, null, 10, 12]);
  expect(stack.capacity).toBe(64);
  expect(stack.axisMax).toBe(64);
});

// Bug: CPU shown in cores while the tiles and table show a share of the machine.
test('CPU is a share of the machine when the answer has its cores', () => {
  const stack = buildStack(history(), 'cpu');
  expect(stack.unit).toBe('%');
  expect(stack.machine).toEqual([25, 50, null, 6.25, 12.5]);
  expect(stack.capacity).toBe(100);
});

test('only the heaviest three sessions are named; the rest are one area that counts the sessions running', () => {
  const extra = ['a', 'b', 'c'].map((id, index) =>
    series(id, 'session', [index + 1, index + 1, null, 0, 0]),
  );
  const stack = buildStack(history(extra), 'memory');
  const rest = stack.groups.find((group) => group.kind === 'otherSessions');
  expect(rest?.members.length).toBe(1);
  expect(stack.groups.filter((group) => group.kind === 'session').length).toBe(3);
  const readout = readoutAt(stack, 0);
  expect(readout?.lines.map((line) => line.label)).toEqual([
    'cart · builder',
    'c · builder',
    'b · builder',
    '1 other session',
    'Postgres',
  ]);
  expect(readout?.others).toEqual([{ name: 'ai-hub', value: 5 }]);
});

test('the readout opens on the machine’s peak and the arrow keys pass over a gap', () => {
  const stack = buildStack(history(), 'memory');
  expect(peakBucket(stack)).toBe(1);
  expect(stepBucket(stack, 1, 1)).toBe(3);
  expect(stepBucket(stack, 3, -1)).toBe(1);
  expect(stepBucket(stack, 0, -1)).toBe(0);
  expect(stepBucket(stack, 4, 5)).toBe(4);
});

test.each<[number, number]>([
  [62.7, 16],
  [100, 25],
  [3.2, 0.8],
])('axisStep(%p) is a round figure', (top, step) => {
  expect(axisStep(top)).toBeCloseTo(step, 9);
});

// Bug: Yesterday asks for a window that reaches into today, or 7 days asks for more than the server answers (400).
test('the windows are today so far, the whole day before, and exactly 7 days', () => {
  const now = new Date(2026, 10, 30, 14, 32, 10).getTime();
  const today = historyWindow('today', now);
  expect(new Date(today.from).getTime()).toBe(new Date(2026, 10, 30).getTime());
  expect(new Date(today.to).getTime()).toBe(now);
  const yesterday = historyWindow('yesterday', now);
  expect(new Date(yesterday.from).getTime()).toBe(new Date(2026, 10, 29).getTime());
  expect(yesterday.to).toBe(today.from);
  const week = historyWindow('week', now);
  expect(Date.parse(week.to) - Date.parse(week.from)).toBe(7 * 24 * 3600 * 1000);
});
