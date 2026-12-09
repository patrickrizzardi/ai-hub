import { describe, expect, test } from 'bun:test';

import { checklistItem } from './fixtures';
import { lineViewOf, STALE_AT_MINUTES } from './stand';

const now = new Date('2026-12-09T12:00:00.000Z');
const minutesAgo = (minutes: number): string =>
  new Date(now.getTime() - minutes * 60_000).toISOString();
const line = (changedAt: string) => ({ text: 'Building', progress: null, changedAt });

describe('lineViewOf', () => {
  test('Medium: a working or in-review line goes stale at exactly STALE_AT_MINUTES, and no other status does', () => {
    for (const status of ['inProgress', 'inReview'] as const) {
      const item = checklistItem(1, { status });
      expect(lineViewOf(item, line(minutesAgo(STALE_AT_MINUTES - 1)), now).stale).toBe(false);
      expect(lineViewOf(item, line(minutesAgo(STALE_AT_MINUTES)), now)).toMatchObject({
        stale: true,
        age: '◷ no update for 30 min',
      });
    }
    const waiting = checklistItem(2, { status: 'blocked' });
    expect(lineViewOf(waiting, line(minutesAgo(300)), now)).toMatchObject({
      stale: false,
      age: '· 5 h ago',
    });
  });

  test('Medium: the age reads just now, minutes, then hours', () => {
    const item = checklistItem(1, { status: 'blocked' });
    const ages = [0, 5, 59].map((minutes) => lineViewOf(item, line(minutesAgo(minutes)), now).age);
    expect(ages).toEqual(['· just now', '· 5 min ago', '· 59 min ago']);
  });
});
