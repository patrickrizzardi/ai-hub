import { expect, test } from 'bun:test';

import type { Restart } from './restart';
import { busyKind, gaveUp, RESTART_GIVE_UP_MS, restartTitle, stillRestarting } from './restart';

const restart = (overrides: Partial<Restart> = {}): Restart => ({
  id: 1,
  kind: 'unlock',
  worktreeId: 3,
  startedAt: 1_000,
  answered: false,
  ...overrides,
});

// High tier (a state machine that decides whether the owner sees "restarting", the editor, or the
// give-up note). Catches: a restart whose answer has not come ending because the old launch still
// reads ready (the owner would see the stale editor and an unlock that never landed), an answered
// one still showing after the editor is back, and one that never ends on a failed or stopped editor.
test.each([
  ['unanswered, the old launch still ready', false, 'ready', 1],
  ['unanswered, no editor read yet', false, undefined, 1],
  ['answered, the new launch starting', true, 'starting', 1],
  ['answered, the editor is ready again', true, 'ready', 0],
  ['answered, the editor failed (its own note shows)', true, 'failed', 0],
  ['answered, the editor stopped (its own note shows)', true, 'stopped', 0],
] as const)('a restart %s', (_what, answered, state, waiting) => {
  expect(stillRestarting([restart({ answered })], state)).toHaveLength(waiting);
});

// High tier (the 30 s rule). Catches: an off-by-one at the boundary, giving up early so a slow
// restart is called failed, or never giving up so the owner stares at a spinner forever.
test('VS Code is called gone at 30 s exactly and not a millisecond before', () => {
  const waiting = [restart({ startedAt: 5_000 })];

  expect(gaveUp(waiting, 5_000 + RESTART_GIVE_UP_MS - 1)).toBe(false);
  expect(gaveUp(waiting, 5_000 + RESTART_GIVE_UP_MS)).toBe(true);
  expect(gaveUp([], 99_999_999)).toBe(false);
});

// Medium tier (which strips show the spinner). Catches: an attach busying a strip that is attached,
// or leaving an unattached one idle, and an unlock busying another worktree's strip.
test('a strip is busy for its own unlock or lock, and for an attach only while it is unattached', () => {
  const unlock = [restart({ kind: 'unlock', worktreeId: 3 })];
  const attach = [restart({ kind: 'attach', worktreeId: 9 })];

  expect(busyKind(unlock, 3, true)).toBe('unlock');
  expect(busyKind(unlock, 4, true)).toBeNull();
  expect(busyKind(attach, 9, false)).toBe('attach');
  expect(busyKind(attach, 4, false)).toBe('attach');
  expect(busyKind(attach, 4, true)).toBeNull();
});

test('the restarting note names what it restarts for', () => {
  expect(restartTitle('unlock', 'FE')).toBe('Restarting VS Code to unlock FE');
  expect(restartTitle('lock', 'FE')).toBe('Restarting VS Code to lock FE');
  expect(restartTitle('attach', 'Doc Writer’s worktree')).toBe(
    'Restarting VS Code to add Doc Writer’s worktree',
  );
});
