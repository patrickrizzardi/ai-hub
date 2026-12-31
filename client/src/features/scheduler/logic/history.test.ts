import { describe, expect, test } from 'bun:test';

import type { JobStatsRow } from '@shared/validation/Scheduler';

import {
  contextShare,
  queryOfView,
  sinceOf,
  splitOf,
  statusReason,
  statusWord,
  viewCount,
} from './history';

/*
 * What the History tab counts and asks for. Tier: High (client-side reducers: a chip or split
 * bar that disagrees with the table tells the owner a wrong cost-benefit of a job). Bugs caught:
 * a range that moves every render (so every render is a new request), a chip asking for a status
 * and an outcome at once, counts off the wrong jobs, a division by a zero window or sum.
 */

const countsOf = (over: Partial<JobStatsRow['counts']>): JobStatsRow['counts'] => ({
  runs: 0,
  skipped: 0,
  missed: 0,
  nothingFound: 0,
  reportedFindings: 0,
  madeChanges: 0,
  unfinished: 0,
  averageTokens: null,
  ...over,
});

const rowOf = (jobId: number, counts: JobStatsRow['counts']): JobStatsRow => ({
  jobId,
  jobName: `Job ${jobId}`,
  counts,
});

const rows = [
  rowOf(1, countsOf({ runs: 10, skipped: 1, missed: 2, nothingFound: 5, reportedFindings: 2 })),
  rowOf(2, countsOf({ runs: 4, madeChanges: 3 })),
];

describe('sinceOf', () => {
  test('starts the range at the hour, so one range reads one answer all hour', () => {
    const now = new Date('2025-11-29T16:42:10.000Z');
    expect(sinceOf('7', now)).toBe('2025-11-22T16:00:00.000Z');
    expect(sinceOf('30', now)).toBe('2025-10-30T16:00:00.000Z');
    expect(sinceOf('all', now)).toBeUndefined();
  });
});

describe('queryOfView', () => {
  test('asks for a status or an outcome, never both', () => {
    expect(queryOfView('all')).toEqual({});
    expect(queryOfView('skipped')).toEqual({ status: 'skipped' });
    expect(queryOfView('madeChanges')).toEqual({ outcome: 'madeChanges' });
  });
});

describe('viewCount', () => {
  test('counts a chip over all jobs or one, off the per-job counts', () => {
    expect(viewCount('all', rows, null)).toBe(14);
    expect(viewCount('ran', rows, null)).toBe(11);
    expect(viewCount('nothingFound', rows, null)).toBe(5);
    expect(viewCount('madeChanges', rows, 2)).toBe(3);
    expect(viewCount('reportedFindings', rows, 2)).toBe(0);
  });
});

describe('contextShare', () => {
  test('is a whole percent of the window, and null when a figure is missing', () => {
    expect(contextShare({ peakContextTokens: 84_000, peakContextWindow: 200_000 })).toBe(42);
    expect(contextShare({ peakContextTokens: null, peakContextWindow: 200_000 })).toBeNull();
    expect(contextShare({ peakContextTokens: 5, peakContextWindow: 0 })).toBeNull();
  });
});

describe('splitOf', () => {
  test('shares the three outcomes of their sum, and is zero when there are none', () => {
    expect(splitOf({ nothingFound: 5, reportedFindings: 3, madeChanges: 2 })).toEqual({
      nothingFound: 50,
      reportedFindings: 30,
      madeChanges: 20,
    });
    expect(splitOf({ nothingFound: 0, reportedFindings: 0, madeChanges: 0 })).toEqual({
      nothingFound: 0,
      reportedFindings: 0,
      madeChanges: 0,
    });
  });
});

describe('statusWord', () => {
  test('reads a ran run by its phase and the others by status', () => {
    expect(statusWord({ status: 'ran', phase: 'running' })).toBe('Running');
    expect(statusWord({ status: 'ran', phase: 'waiting' })).toBe('Waiting');
    expect(statusWord({ status: 'skipped', phase: null })).toBe('Skipped');
    expect(statusWord({ status: 'missed', phase: null })).toBe('Missed');
  });
});

describe('High: statusReason (bug: a run skipped by Pause all reading "last run still going" in History, which sends the owner looking for a run that is not there)', () => {
  test('a skipped run gives the hub’s reason, else the run in its way', () => {
    expect(statusReason({ status: 'skipped', skipReason: 'Pause all was on' })).toBe(
      'Pause all was on',
    );
    expect(statusReason({ status: 'skipped', skipReason: null })).toBe('last run still going');
    expect(statusReason({ status: 'missed', skipReason: null })).toBe('the hub was down');
  });
});
