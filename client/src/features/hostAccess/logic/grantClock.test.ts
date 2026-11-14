import { expect, test } from 'bun:test';

import type { SshUntil } from '@shared/validation/SshAccess';

import type { SshAccess } from '../api/types';
import {
  grantClock,
  MAX_GRANT_HOURS,
  parseGrantHours,
  timeLeftLabel,
  untilToKeep,
} from './grantClock';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const start = Date.parse('2026-11-13T10:00:00.000Z');

const grant = (hours: number | null, revokedAt: string | null = null): SshAccess => ({
  id: 1,
  agentId: 7,
  kind: 'base',
  level: 'admin',
  until: hours === null ? { kind: 'none' } : { kind: 'hours', hours },
  expiresAt: hours === null ? null : new Date(start + hours * HOUR).toISOString(),
  createdAt: new Date(start).toISOString(),
  revokedAt,
});

// Bug: a revoked or missing grant still reads as access, so the user believes an agent can reach a server. Tier: High (permission state).
test('no row and a revoked row are no access; no expiry is no limit', () => {
  expect(grantClock(null, start)).toEqual({ kind: 'none' });
  expect(grantClock(grant(4, new Date(start).toISOString()), start)).toEqual({ kind: 'none' });
  expect(grantClock(grant(null), start + 99 * HOUR)).toEqual({ kind: 'noLimit' });
});

// Bug: a grant whose timer has run out still shows as live. Tier: High (permission state).
test('a grant past its end reads as ended, at the end, not at the read', () => {
  expect(grantClock(grant(1), start + 2 * HOUR)).toEqual({ kind: 'ended', endedAt: start + HOUR });
  expect(grantClock(grant(1), start + HOUR).kind).toBe('ended');
});

test('a 4 hour grant an hour and 19 minutes in has one tick gone, one part, two live', () => {
  const clock = grantClock(grant(4), start + HOUR + 19 * MINUTE);
  expect(clock).toMatchObject({ kind: 'timed', soon: false, msLeft: 2 * HOUR + 41 * MINUTE });
  expect(clock.kind === 'timed' && clock.ticks).toEqual(['gone', 'part', 'live', 'live']);
});

test('under 15 minutes left it is soon, and the strip counts five-minute ticks', () => {
  const clock = grantClock(grant(4), start + 4 * HOUR - 4 * MINUTE);
  expect(clock).toMatchObject({ kind: 'timed', soon: true });
  expect(clock.kind === 'timed' && clock.ticks).toEqual(['gone', 'gone', 'part']);
});

test('a 720 hour grant draws at most 24 ticks', () => {
  const clock = grantClock(grant(720), start);
  expect(clock.kind === 'timed' && clock.ticks.length).toBe(24);
});

// Bug: the hours field sends a value the hub refuses (0, 721, 1.5, text). Tier: High (validator).
test.each<[string, number | null]>([
  ['1', 1],
  [' 4 ', 4],
  [String(MAX_GRANT_HOURS), MAX_GRANT_HOURS],
  ['0', null],
  [String(MAX_GRANT_HOURS + 1), null],
  ['1.5', null],
  ['', null],
  ['two', null],
])('parseGrantHours(%p)', (text, expected) => {
  expect(parseGrantHours(text)).toBe(expected);
});

test.each<[number, string]>([
  [2 * HOUR + 41 * MINUTE, '2h 41m left'],
  [3 * HOUR, '3h left'],
  [11 * MINUTE, '11m left'],
  [5_000, '1m left'],
])('timeLeftLabel(%p) is %s', (ms, label) => {
  expect(timeLeftLabel(ms)).toBe(label);
});

// Bug: flipping the level sends hours that lengthen the access, send 0 (a 400), lose "no limit", or turn a card or plan timer into a clock one. Tier: High (permission state).
test('a flip keeps the whole hours left, at least 1, no limit as none, and a card or plan as it was', () => {
  const left = (hours: number, spent: number): SshUntil =>
    untilToKeep(grantClock(grant(hours), start + spent));
  expect(left(4, HOUR + 19 * MINUTE)).toEqual({ kind: 'hours', hours: 2 });
  expect(left(4, 4 * HOUR - 10 * MINUTE)).toEqual({ kind: 'hours', hours: 1 });
  expect(left(MAX_GRANT_HOURS, 0)).toEqual({ kind: 'hours', hours: MAX_GRANT_HOURS });
  expect(untilToKeep(grantClock(grant(null), start))).toEqual({ kind: 'none' });
  const cardGrant: SshAccess = { ...grant(null), until: { kind: 'task', taskId: 12 } };
  expect(untilToKeep(grantClock(cardGrant, start))).toEqual({ kind: 'task', taskId: 12 });
});

// Bug: a grant that waits on a card or plan reads as "no limit" (it has no expiresAt), so the user thinks it never ends. Tier: High (permission state).
test('a grant until a card or plan is done reads as waiting on it, not as no limit', () => {
  const cardGrant: SshAccess = { ...grant(null), until: { kind: 'task', taskId: 12 } };
  expect(grantClock(cardGrant, start)).toEqual({
    kind: 'waits',
    until: { kind: 'task', taskId: 12 },
  });
  const planGrant: SshAccess = { ...grant(null), until: { kind: 'plan', planId: 7 } };
  expect(grantClock(planGrant, start).kind).toBe('waits');
  expect(grantClock({ ...cardGrant, revokedAt: new Date(start).toISOString() }, start)).toEqual({
    kind: 'none',
  });
});
