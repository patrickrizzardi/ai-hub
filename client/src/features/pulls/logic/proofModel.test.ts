import { describe, expect, it } from 'bun:test';

import type { ProofDrive, TouchedEntry } from './proofModel';
import { ciSummaryOf, coverageOf, stationsOf, tagDrives } from './proofModel';

const drive = (id: string, startedAt: string, extra: Partial<ProofDrive> = {}): ProofDrive => ({
  id,
  kind: 'script',
  status: 'finished',
  sessionId: null,
  artifactId: null,
  startedAt,
  endedAt: null,
  routes: [],
  ...extra,
});

describe('tagDrives', () => {
  it('numbers drives D1, D2 in the order they started, not the order given', () => {
    const tagged = tagDrives([
      drive('later', '2026-12-08T14:40:00Z'),
      drive('earlier', '2026-12-08T14:29:00Z'),
    ]);
    expect(tagged.map((entry) => [entry.tag, entry.drive.id])).toEqual([
      ['D1', 'earlier'],
      ['D2', 'later'],
    ]);
  });
});

describe('stationsOf', () => {
  it('puts each route at its time after the drive started, in seconds', () => {
    const stations = stationsOf(
      drive('d', '2026-12-08T14:29:00.000Z', {
        routes: [
          { route: '/today', at: '2026-12-08T14:29:00.000Z' },
          { route: '/habits/31', at: '2026-12-08T14:29:09.400Z' },
        ],
      }),
    );
    expect(stations.map((station) => [station.number, station.offsetSeconds])).toEqual([
      [1, 0],
      [2, 9.4],
    ]);
  });

  it('never goes before the start of the video', () => {
    const [station] = stationsOf(
      drive('d', '2026-12-08T14:29:05Z', {
        routes: [{ route: '/today', at: '2026-12-08T14:29:04Z' }],
      }),
    );
    expect(station?.offsetSeconds).toBe(0);
  });
});

describe('ciSummaryOf', () => {
  const check = (name: string, verdict: 'pass' | 'fail' | 'pending' | 'skipped') => ({
    name,
    verdict,
  });
  it('is none without a CI result', () => {
    expect(ciSummaryOf(null).state).toBe('none');
    expect(ciSummaryOf({ checks: [], running: 0 }).state).toBe('none');
  });
  it('is passed only when no check is pending and no run is unfinished', () => {
    expect(
      ciSummaryOf({ checks: [check('a', 'pass'), check('b', 'skipped')], running: 0 }).state,
    ).toBe('passed');
    expect(ciSummaryOf({ checks: [check('a', 'pass')], running: 1 }).state).toBe('running');
    expect(
      ciSummaryOf({ checks: [check('a', 'pass'), check('b', 'pending')], running: 0 }),
    ).toMatchObject({
      state: 'running',
      done: 1,
      total: 2,
    });
  });
  it('is failed, naming the failing checks, whatever else is pending', () => {
    expect(
      ciSummaryOf({ checks: [check('lint', 'fail'), check('test', 'pending')], running: 1 }),
    ).toMatchObject({ state: 'failed', failing: ['lint'] });
  });
});

describe('coverageOf', () => {
  const entry = (id: string, drivenBy: Array<string>): TouchedEntry => ({
    id,
    title: id,
    fileCount: 1,
    drivenBy,
  });
  it('counts a path as undriven when no drive visited it', () => {
    const coverage = coverageOf([entry('a', ['d1']), entry('b', []), entry('c', ['d2'])]);
    expect(coverage.touched).toBe(3);
    expect(coverage.driven).toBe(2);
    expect(coverage.undriven.map((item) => item.id)).toEqual(['b']);
  });
});
