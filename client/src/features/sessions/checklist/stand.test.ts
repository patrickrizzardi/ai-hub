import { describe, expect, test } from 'bun:test';

import { checklistItem } from './fixtures';
import { hoverText, lineViewOf, STALE_AT_MINUTES } from './stand';
import { minutesAgo } from '@/test/kit';

const now = new Date('2026-12-09T12:00:00.000Z');
const line = (changedAt: string) => ({ text: 'Building', progress: null, changedAt });

describe('lineViewOf', () => {
  test('Medium: a working or in-review line goes stale at exactly STALE_AT_MINUTES, and no other status does', () => {
    for (const status of ['inProgress', 'inReview'] as const) {
      const item = checklistItem(1, { status });
      expect(
        lineViewOf(item, line(minutesAgo(STALE_AT_MINUTES - 1, now.getTime())), now).stale,
      ).toBe(false);
      expect(
        lineViewOf(item, line(minutesAgo(STALE_AT_MINUTES, now.getTime())), now),
      ).toMatchObject({
        stale: true,
        age: '◷ no update for 30 min',
      });
    }
    const waiting = checklistItem(2, { status: 'blocked' });
    expect(lineViewOf(waiting, line(minutesAgo(300, now.getTime())), now)).toMatchObject({
      stale: false,
      age: '· 5 h ago',
    });
  });

  test('Medium: the age reads just now, minutes, then hours', () => {
    const item = checklistItem(1, { status: 'blocked' });
    const ages = [0, 5, 59].map(
      (minutes) => lineViewOf(item, line(minutesAgo(minutes, now.getTime())), now).age,
    );
    expect(ages).toEqual(['· just now', '· 5 min ago', '· 59 min ago']);
  });
});

describe('hoverText', () => {
  test('Low: the hover names agent, card and status, and a working card its time in the mockup short form', () => {
    const working = checklistItem(1812, {
      status: 'inProgress',
      assignedAgentName: 'Frontend Engineer',
      statusChangedAt: minutesAgo(14, now.getTime()),
    });
    expect(hoverText(working, now)).toBe('Frontend Engineer · #1812 · Working 14m');
    const longRunning = { ...working, statusChangedAt: minutesAgo(135, now.getTime()) };
    expect(hoverText(longRunning, now)).toBe('Frontend Engineer · #1812 · Working 2h');
    expect(hoverText(checklistItem(7, { status: 'queued' }), now)).toBe(
      'No agent yet · #7 · Queued',
    );
  });
});
