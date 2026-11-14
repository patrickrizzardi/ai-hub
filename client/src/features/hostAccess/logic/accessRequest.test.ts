import { expect, test } from 'bun:test';

import type { SshAccessStanding } from '@shared/validation/LibraryChange';

import type { SshUntil } from '@shared/validation/SshAccess';
import { untilOfHours } from '@shared/validation/SshAccess';

import { accessSwap, approveEffect, approveLabel } from './accessRequest';

const until = (hours: number | null): SshUntil => untilOfHours(hours);
const HOUR = 3_600_000;
const now = Date.parse('2026-11-13T14:00:00.000Z');
const at = (hours: number): string => new Date(now + hours * HOUR).toISOString();

const standing = (
  effective: SshAccessStanding['effective'],
  base: SshAccessStanding['base'],
): SshAccessStanding => ({ effective, base });
const nothing = { kind: null, expiresAt: null, until: null, level: null } as const;
const base = (hours: number | null): SshAccessStanding['base'] => ({
  kind: 'base',
  expiresAt: hours === null ? null : at(hours),
  until: hours === null ? { kind: 'none' } : { kind: 'hours', hours },
  level: 'admin',
});

// Bug: the card says "returns to X" when X ends first, or hides what the agent holds now, so the owner approves blind. Tier: Medium (state shown before a permission decision).
test('over no access there is nothing to return to, and approving is more access', () => {
  const swap = accessSwap(standing(nothing, nothing), until(4), now);
  expect(swap).toMatchObject({
    direction: 'more',
    returns: { kind: 'none' },
    endsAt: now + 4 * HOUR,
  });
});

test('over standing access it returns to it', () => {
  const swap = accessSwap(standing(base(null), base(null)), until(4), now);
  expect(swap).toMatchObject({
    now: { kind: 'noLimit' },
    direction: 'less',
    returns: { kind: 'base', holding: { kind: 'noLimit' } },
  });
});

test('direction compares how far each reaches: later is more, sooner is less, equal is the same', () => {
  const held = standing(base(2), base(2));
  expect(accessSwap(held, until(4), now).direction).toBe('more');
  expect(accessSwap(held, until(1), now).direction).toBe('less');
  expect(accessSwap(held, until(2), now).direction).toBe('same');
  expect(accessSwap(held, until(null), now).direction).toBe('more');
});

test('a base that ends before the temporary access ends leaves nothing to return to', () => {
  const swap = accessSwap(standing(base(1), base(1)), until(4), now);
  expect(swap.returns).toEqual({ kind: 'baseEndsFirst', endsAt: now + HOUR });
  expect(accessSwap(standing(base(1), base(1)), until(null), now).returns.kind).toBe(
    'baseEndsFirst',
  );
});

test('a layer already running is temporary and returns to the base; a lapsed grant reads as none', () => {
  const layer = {
    kind: 'layer',
    expiresAt: at(1),
    until: { kind: 'hours', hours: 1 },
    level: 'admin',
  } as const;
  const swap = accessSwap(standing(layer, base(null)), until(2), now);
  expect(swap).toMatchObject({ nowIsTemporary: true, nowReturns: { kind: 'base' } });
  expect(accessSwap(standing(base(-1), nothing), until(2), now).now).toEqual({ kind: 'none' });
});

test('the solid button names the exact grant', () => {
  expect(approveLabel(until(4), 'admin')).toBe('Approve: SSH admin access for 4 h');
  expect(approveLabel(until(null), 'observe')).toBe('Approve: SSH observe access, no limit');
});

// Bug: a request that asks for access until a card or plan is done is shown as an hours or no-limit grant, so the owner approves the wrong end. Tier: Medium (state shown before a permission decision).
test('a request until a card or plan is done reads as that, over no access and over a timer', () => {
  const card: SshUntil = { kind: 'task', taskId: 12 };
  const plan: SshUntil = { kind: 'plan', planId: 7 };
  expect(approveLabel(card, 'admin')).toBe('Approve: SSH admin access until card #12 is done');
  expect(approveLabel(plan, 'observe')).toBe('Approve: SSH observe access until plan #7 is done');

  const overNothing = accessSwap(standing(nothing, nothing), card, now);
  expect(overNothing).toMatchObject({ direction: 'more', endsAt: null, returns: { kind: 'none' } });
  expect(approveEffect(overNothing, card, 'admin')).toBe(
    'SSH admin access until card #12 is done, then no access again.',
  );

  // a base that ends on the clock cannot be said to end first: the card may be done sooner or later
  const overTimer = accessSwap(standing(base(1), base(1)), card, now);
  expect(overTimer.returns).toMatchObject({ kind: 'base' });
  expect(overTimer.direction).toBe('same');
  expect(accessSwap(standing(base(null), base(null)), card, now).direction).toBe('less');
});
