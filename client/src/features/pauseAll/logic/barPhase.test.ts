import { describe, expect, test } from 'bun:test';

import type { PauseAllState } from '@shared/validation/PauseAll';

import { barPhaseOf, stopProgressOf } from './barPhase';

const state = (overrides: Partial<PauseAllState> = {}): PauseAllState => ({
  allPaused: false,
  kind: null,
  pausedAt: null,
  toStop: 0,
  running: 0,
  held: 0,
  sessions: [],
  runningIds: [],
  runningByProject: [],
  runningLeadIds: [],
  pausedOwn: 0,
  ownPaused: [],
  ...overrides,
});

const idle = { pauseRequested: false, resumeRequested: false };

describe('barPhaseOf', () => {
  test('shows pausing the moment of the click, before any state arrives', () => {
    expect(barPhaseOf({ state: state(), pauseRequested: true, resumeRequested: false })).toBe(
      'pausing',
    );
  });

  test('shows paused only when every run has stopped', () => {
    const paused = { allPaused: true, pausedAt: '2026-11-24T14:02:00.000Z', toStop: 4 };
    expect(barPhaseOf({ state: state({ ...paused, running: 2 }), ...idle })).toBe('pausing');
    expect(barPhaseOf({ state: state({ ...paused, running: 0 }), ...idle })).toBe('paused');
  });

  test('shows resuming while the resume answer is out, then the normal bar', () => {
    const paused = state({ allPaused: true, toStop: 1 });
    expect(barPhaseOf({ state: paused, pauseRequested: false, resumeRequested: true })).toBe(
      'resuming',
    );
    expect(barPhaseOf({ state: state({ running: 3 }), ...idle })).toBe('running');
  });
});

describe('stopProgressOf', () => {
  test('counts the runs that stopped of those set out to stop', () => {
    expect(stopProgressOf(state({ allPaused: true, toStop: 4, running: 2 }))).toEqual({
      stopped: 2,
      total: 4,
    });
  });

  test('has no count while nothing is paused or before the first read', () => {
    expect(stopProgressOf(state({ running: 2 }))).toBeNull();
    expect(stopProgressOf(undefined)).toBeNull();
  });
});
