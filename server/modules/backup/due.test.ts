import { describe, expect, test } from 'bun:test';
import { isDue } from './due';

/*
 * When the daily run starts (due.ts): High tier (a backup that silently never runs, or runs every
 * minute). Each row names the bug it catches. Times are UTC.
 */
const at = (text: string): Date => new Date(`${text}Z`);

describe('isDue', () => {
  test.each([
    [
      'a minute before the run time (bug: running before the set time)',
      '2026-11-30T02:59:00',
      '03:00',
      null,
      false,
    ],
    [
      'exactly at the run time, never run before (bug: not running at the set time itself (off by one))',
      '2026-11-30T03:00:00',
      '03:00',
      null,
      true,
    ],
    [
      'hours after the run time, never run before (bug: a hub that was down at the set time never catching up)',
      '2026-11-30T15:30:00',
      '03:00',
      null,
      true,
    ],
    [
      'hours after, last run yesterday',
      '2026-11-30T15:30:00',
      '03:00',
      '2026-11-29T03:00:05',
      true,
    ],
    [
      'after the run time, already run today (bug: running again every minute after the run)',
      '2026-11-30T03:05:00',
      '03:00',
      '2026-11-30T03:00:05',
      false,
    ],
    [
      "the last run started just before today's time (bug: a run started a second before the set time counted as today's, so none ran at it)",
      '2026-11-30T03:00:30',
      '03:00',
      '2026-11-30T02:59:59',
      true,
    ],
    [
      "run time moved to later today (bug: the run time moved later after today's run; the new time still gets its run)",
      '2026-11-30T16:00:00',
      '15:30',
      '2026-11-30T03:00:05',
      true,
    ],
    [
      'midnight run time at 00:00 (bug: midnight handled as 24:00 or skipped)',
      '2026-11-30T00:00:00',
      '00:00',
      '2026-11-29T00:00:03',
      true,
    ],
    [
      'the last minute of the day, run today',
      '2026-11-30T23:59:00',
      '23:59',
      '2026-11-30T23:59:00',
      false,
    ],
  ])('High: %s', (_name, now, runTime, lastStartedAt, expected) => {
    expect(
      isDue({
        now: at(now),
        runTime,
        lastStartedAt: lastStartedAt === null ? null : at(lastStartedAt),
      }),
    ).toBe(expected);
  });
});
