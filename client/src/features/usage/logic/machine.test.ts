import type { ProjectLive, SessionLive } from '@shared/validation/ResourceUsage';
import { expect, test } from 'bun:test';

import {
  cpuShare,
  formatAgainstLimit,
  formatMemory,
  formatShare,
  groupSessions,
  projectRows,
  sortedProjectRows,
  defaultProjectSort,
} from './machine';

const GIB = 1024 ** 3;

const session = (id: string, memoryBytes: number): SessionLive => ({
  sessionId: id,
  title: id,
  agent: null,
  processes: 3,
  cpuCores: 0.5,
  memoryBytes,
  heaviest: null,
});

const project = (id: number | null, memoryBytes: number, name: string | null): ProjectLive => ({
  projectId: id,
  projectName: name,
  cpuCores: 1,
  memoryBytes,
  pids: 5,
  sessions: [],
  services: [],
});

// Bug: a size shows in the wrong unit or rounds across a unit boundary ("1024 MB"), or a tiny
// share reads as "0%" so the table says a busy-looking project uses nothing. Tier: High (formatters).
test.each<[number, string]>([
  [0, '0 MB'],
  [1, '<1 MB'],
  [512 * 1024 ** 2, '512 MB'],
  [GIB, '1.0 GB'],
  [22.44 * GIB, '22.4 GB'],
])('formatMemory(%p) is %s', (bytes, shown) => {
  expect(formatMemory(bytes)).toBe(shown);
});

test.each<[number, string]>([
  [0, '0%'],
  [0.004, '<1%'],
  [0.005, '1%'],
  [0.384, '38%'],
])('formatShare(%p) is %s', (fraction, shown) => {
  expect(formatShare(fraction)).toBe(shown);
});

test('a container reads against its limit in the limit’s unit', () => {
  expect(formatAgainstLimit(3.6 * GIB, 4 * GIB)).toBe('3.6 / 4 GB');
  expect(formatAgainstLimit(200 * 1024 ** 2, 512 * 1024 ** 2)).toBe('200 / 512 MB');
});

// Bug: with the machine's total unreadable, a percentage is made up (cores over a guessed count).
test('a share of the machine is cores over its cores, and none without a machine reading', () => {
  const machine = { cores: 16, cpuFraction: 0.5, memoryUsedBytes: 1, memoryTotalBytes: 2 };
  expect(cpuShare(4, machine)).toBe(0.25);
  expect(cpuShare(4, null)).toBeNull();
});

// Bug: one small session gets a "1 more session" row that hides as much as it saves, or the small
// sessions stay listed one by one and push the services out of sight. Tier: High (reducer).
test('sessions under 1 GB fold only when two or more are that small', () => {
  const big = session('big', 3 * GIB);
  expect(groupSessions([big, session('a', GIB / 2)])).toEqual({
    shown: [big, session('a', GIB / 2)],
    folded: [],
  });
  const grouped = groupSessions([big, session('a', GIB / 2), session('b', GIB / 4)]);
  expect(grouped.shown).toEqual([big]);
  expect(grouped.folded.map((one) => one.sessionId)).toEqual(['a', 'b']);
});

test('projects sort by memory, high to low, then by name so equal rows keep a stable order', () => {
  const rows = projectRows([
    project(1, 2 * GIB, 'beta'),
    project(null, 9 * GIB, null),
    project(2, 2 * GIB, 'alpha'),
  ]);
  expect(sortedProjectRows(rows, defaultProjectSort).map((row) => row.name)).toEqual([
    'No project',
    'alpha',
    'beta',
  ]);
  expect(
    sortedProjectRows(rows, { key: 'project', direction: 'asc' }).map((row) => row.name),
  ).toEqual(['alpha', 'beta', 'No project']);
});
