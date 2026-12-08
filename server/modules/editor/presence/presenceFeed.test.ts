import { expect, test } from 'bun:test';
import type { EditorPresenceFile } from '../../../../shared/validation/EditorPresence';
import { PRESENCE_FILE_DEBOUNCE_MS } from '../../../../shared/validation/EditorPresence';
import type { BoundRoot, PlaceRoot } from '../access';
import { createPresenceFeed } from './presenceFeed';

/*
 * When the presence file is rewritten (presenceFeed.ts): once for a burst, never later than the
 * debounce, once more for a change that lands during a write, never after the editor stopped. Bugs:
 * a write per tool call (a busy agent makes dozens a second), a change lost because it arrived
 * mid-write, a stopped editor's file still being rewritten, a launch that goes on with no file.
 */

const OWNER: PlaceRoot = { worktreeId: 1, path: '/w/1', branch: 'main', ownerWorktree: true };
const BOUND: BoundRoot = { ...OWNER, access: 'rw' };
const ROOTS = { known: [OWNER], bound: [BOUND] };
const DEBOUNCE_MS = 20;

const settle = async (ms = 80): Promise<void> => Bun.sleep(ms);

const feedWith = (
  write: (projectId: number, content: EditorPresenceFile) => Promise<void>,
): ReturnType<typeof createPresenceFeed> =>
  createPresenceFeed({
    lanes: async () => Promise.resolve([{ id: 1, mine: true, who: null }]),
    held: () => [],
    write,
    debounceMs: DEBOUNCE_MS,
  });

test('the hub rewrites at most 250 ms after a change', () => {
  expect(PRESENCE_FILE_DEBOUNCE_MS).toBeLessThanOrEqual(250);
});

// Medium tier.
test('prepare writes at once, a burst of changes is one write, and a change during a write is written after it', async () => {
  const writes: Array<number> = [];
  let blocked: Promise<void> | null = null;
  const feed = feedWith(async (projectId) => {
    writes.push(projectId);
    await blocked;
  });
  await feed.prepare(5, ROOTS);
  expect(writes).toEqual([5]);

  for (let call = 0; call < 10; call += 1) feed.presenceChanged(5);
  await settle();
  expect(writes).toEqual([5, 5]);

  // the next write is held open while two more changes arrive: they ride on one write after it
  const gate = Promise.withResolvers<void>();
  blocked = gate.promise;
  feed.presenceChanged(5);
  await settle();
  expect(writes.length).toBe(3);
  feed.presenceChanged(5);
  feed.presenceChanged(5);
  await settle();
  expect(writes.length).toBe(3);
  blocked = null;
  gate.resolve();
  await settle();
  expect(writes.length).toBe(4);
});

// Medium tier.
test('a stopped editor is not written again, and one with no feed ignores presence', async () => {
  const writes: Array<number> = [];
  const feed = feedWith(async (projectId) => {
    writes.push(projectId);
    return Promise.resolve();
  });
  feed.presenceChanged(5);
  await settle();
  expect(writes).toEqual([]);
  await feed.prepare(5, ROOTS);
  feed.presenceChanged(5);
  feed.rootsChanged(5, null);
  await settle();
  expect(writes).toEqual([5]);
});

// Medium tier.
test('a root change rewrites the file, and a launch whose file cannot be written is refused', async () => {
  let writes = 0;
  const feed = feedWith(async () => {
    writes += 1;
    return Promise.resolve();
  });
  await feed.prepare(5, ROOTS);
  feed.rootsChanged(5, { known: [OWNER], bound: [{ ...BOUND, access: 'ro' }] });
  await settle();
  expect(writes).toBe(2);

  const broken = createPresenceFeed({
    lanes: async () => Promise.resolve([{ id: 1, mine: true, who: null }]),
    held: () => [],
    write: async () => Promise.reject(new Error('disk full')),
    debounceMs: DEBOUNCE_MS,
  });
  await expect(broken.prepare(6, ROOTS)).rejects.toThrow('disk full');
});
