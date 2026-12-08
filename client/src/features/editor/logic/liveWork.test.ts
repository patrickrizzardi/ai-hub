import { expect, test } from 'bun:test';

import type { LiveWorkSnapshot, PresenceEntry, WorktreeLive } from '@shared/validation/LiveWork';

import {
  activePresence,
  addPresence,
  collisionTally,
  lastPresence,
  lastWrite,
  meterHeights,
  presenceNow,
  swapWorktreeLive,
} from './liveWork';

const T0 = Date.parse('2026-12-07T14:00:00.000Z');
const entry = (kind: PresenceEntry['kind'], path: string, secondsAgo: number): PresenceEntry => ({
  worktreeId: 4,
  sessionId: 's',
  agentName: 'Frontend Engineer',
  path,
  kind,
  line: null,
  at: new Date(T0 - secondsAgo * 1_000).toISOString(),
});
const empty: LiveWorkSnapshot = { presence: [], worktrees: [], collisions: [] };

// High tier (the clock rules of a marker). Catches: a ✎ left showing after its 15 s (or an ◎ after
// 8 s), which tells the owner an agent is in a file it left, and one dropped a second early.
test.each([
  ['editing', 14, true],
  ['editing', 15, false],
  ['reading', 7, true],
  ['reading', 8, false],
] as const)('a %s entry %i s old is shown: %p', (kind, secondsAgo, shown) => {
  expect(activePresence([entry(kind, 'a.ts', secondsAgo)], T0)).toHaveLength(shown ? 1 : 0);
});

test('presence shows the newest editing entry before any reading one, and a push never goes back in time', () => {
  const reading = entry('reading', 'r.ts', 1);
  const editing = entry('editing', 'e.ts', 9);
  expect(presenceNow([reading, editing], 4, T0)?.path).toBe('e.ts');
  expect(presenceNow([reading, editing], 5, T0)).toBeUndefined();

  const kept = addPresence(
    { ...empty, presence: [entry('editing', 'e.ts', 1)] },
    entry('editing', 'e.ts', 6),
  );
  expect(kept.presence).toHaveLength(1);
  expect(Date.parse(kept.presence[0]?.at ?? '')).toBe(T0 - 1_000);
});

// High tier (a reducer). Catches: a pushed row for a worktree the snapshot lacks (made after the GET)
// being dropped, so its strip never appears until a reload.
test('a pushed worktree row replaces its own and adds a new worktree', () => {
  const row = (worktreeId: number, branch: string): WorktreeLive =>
    ({ worktreeId, branch }) as WorktreeLive;
  const first = swapWorktreeLive({ ...empty, worktrees: [row(1, 'a')] }, row(1, 'b'));
  expect(first.worktrees.map((held) => held.branch)).toEqual(['b']);
  expect(swapWorktreeLive(first, row(2, 'c')).worktrees).toHaveLength(2);
});

test('a worktree counts the files it shares and, of those, the ones on the same lines', () => {
  const collisions = [
    { path: 'a', worktreeIds: [1, 2], overlap: 'sameLines' as const },
    { path: 'b', worktreeIds: [1, 3], overlap: 'differentLines' as const },
    { path: 'c', worktreeIds: [2, 3], overlap: 'sameLines' as const },
  ];
  expect(collisionTally(collisions, 1)).toEqual({ files: 2, sameLines: 1 });
  expect(collisionTally(collisions, 9)).toEqual({ files: 0, sameLines: 0 });
});

test('meter bars are a 2px tick for no writes, 2px more per file, and never taller than 18px', () => {
  expect(meterHeights([0, 1, 2, 3, 8, 50, 0, 0, 0, 4])).toEqual([2, 4, 6, 8, 18, 18, 2, 2, 2, 10]);
  expect(meterHeights([1, 1])).toHaveLength(10);
});

// High tier (what a strip names while the feed is down). Catches: a paused strip still reading the
// agent as in a file after its hold ran out, or dropping the file it was last seen in.
test('the last presence is the newest entry of that worktree whatever its age, or nothing', () => {
  const entries = [
    entry('reading', 'old.ts', 600),
    entry('editing', 'newer.ts', 300),
    { ...entry('editing', 'other.ts', 1), worktreeId: 9 },
  ];

  expect(lastPresence(entries, 4)?.path).toBe('newer.ts');
  expect(lastPresence(entries, 7)).toBeUndefined();
});

// High tier (the unlock confirm's "last write" clause). Catches: reading counted as a write, the
// newest edit not winning over an older one, another worktree's edit used, an expired edit dropped
// (the clause names the last write whatever its age), and a negative age from a skewed clock.
test('lastWrite is the newest edit in the worktree, however old, and never a read', () => {
  const entries = [
    entry('editing', 'old.ts', 300),
    entry('editing', 'new.ts', 40),
    entry('reading', 'read.ts', 1),
    { ...entry('editing', 'elsewhere.ts', 2), worktreeId: 9 },
  ];
  expect(lastWrite(entries, 4, T0)).toEqual({ secondsAgo: 40, path: 'new.ts' });
  expect(lastWrite([entry('reading', 'read.ts', 1)], 4, T0)).toBeNull();
  expect(lastWrite([], 4, T0)).toBeNull();
  expect(lastWrite([entry('editing', 'ahead.ts', -5)], 4, T0)).toEqual({
    secondsAgo: 0,
    path: 'ahead.ts',
  });
});
