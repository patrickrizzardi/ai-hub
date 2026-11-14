import { expect, test } from 'bun:test';

import type { SshAccessStanding } from '@shared/validation/LibraryChange';

import { accessSwap, approveLabel } from './accessRequest';

const HOUR = 3_600_000;
const now = Date.parse('2026-11-13T14:00:00.000Z');
const at = (hours: number): string => new Date(now + hours * HOUR).toISOString();

const standing = (
  effective: SshAccessStanding['effective'],
  base: SshAccessStanding['base'],
): SshAccessStanding => ({ effective, base });
const nothing = { kind: null, expiresAt: null } as const;
const base = (hours: number | null): SshAccessStanding['base'] => ({
  kind: 'base',
  expiresAt: hours === null ? null : at(hours),
});

// Bug: the card says "returns to X" when X ends first, or hides what the agent holds now, so the owner approves blind. Tier: Medium (state shown before a permission decision).
test('over no access there is nothing to return to, and approving is more access', () => {
  const swap = accessSwap(standing(nothing, nothing), 4, now);
  expect(swap).toMatchObject({
    direction: 'more',
    returns: { kind: 'none' },
    endsAt: now + 4 * HOUR,
  });
});

test('over standing access it returns to it', () => {
  const swap = accessSwap(standing(base(null), base(null)), 4, now);
  expect(swap).toMatchObject({
    now: { kind: 'noLimit' },
    direction: 'less',
    returns: { kind: 'base', holding: { kind: 'noLimit' } },
  });
});

test('direction compares how far each reaches: later is more, sooner is less, equal is the same', () => {
  const held = standing(base(2), base(2));
  expect(accessSwap(held, 4, now).direction).toBe('more');
  expect(accessSwap(held, 1, now).direction).toBe('less');
  expect(accessSwap(held, 2, now).direction).toBe('same');
  expect(accessSwap(held, null, now).direction).toBe('more');
});

test('a base that ends before the temporary access ends leaves nothing to return to', () => {
  const swap = accessSwap(standing(base(1), base(1)), 4, now);
  expect(swap.returns).toEqual({ kind: 'baseEndsFirst', endsAt: now + HOUR });
  expect(accessSwap(standing(base(1), base(1)), null, now).returns.kind).toBe('baseEndsFirst');
});

test('a layer already running is temporary and returns to the base; a lapsed grant reads as none', () => {
  const layer = { kind: 'layer', expiresAt: at(1) } as const;
  const swap = accessSwap(standing(layer, base(null)), 2, now);
  expect(swap).toMatchObject({ nowIsTemporary: true, nowReturns: { kind: 'base' } });
  expect(accessSwap(standing(base(-1), nothing), 2, now).now).toEqual({ kind: 'none' });
});

test('the solid button names the exact grant', () => {
  expect(approveLabel(4, 'admin')).toBe('Approve: SSH admin access for 4 h');
  expect(approveLabel(null, 'observe')).toBe('Approve: SSH observe access, no limit');
});
