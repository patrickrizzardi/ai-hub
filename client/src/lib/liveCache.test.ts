import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'bun:test';

import { applyVersioned, createPushQueues } from './liveCache';
import { heldGate } from '@/test/kit';

interface Row {
  readonly id: number;
  readonly version: number;
  readonly note?: string;
}

test.each([
  ['an older row is dropped', [{ id: 1, version: 3 }], { id: 1, version: 2 }, true, null],
  [
    'an equal version replaces',
    [{ id: 1, version: 3 }],
    { id: 1, version: 3, note: 'x' },
    true,
    [{ id: 1, version: 3, note: 'x' }],
  ],
  [
    'a newer row replaces',
    [{ id: 1, version: 3 }],
    { id: 1, version: 4 },
    true,
    [{ id: 1, version: 4 }],
  ],
  [
    'an unknown row is added',
    [{ id: 1, version: 3 }],
    { id: 2, version: 1 },
    true,
    [
      { id: 1, version: 3 },
      { id: 2, version: 1 },
    ],
  ],
  [
    'a row that does not belong takes its older self out',
    [{ id: 1, version: 3 }],
    { id: 1, version: 4 },
    false,
    [],
  ],
  [
    'a stale row that does not belong changes nothing',
    [{ id: 1, version: 5 }],
    { id: 1, version: 4 },
    false,
    null,
  ],
  [
    'a row that does not belong and is not held changes nothing',
    [],
    { id: 1, version: 1 },
    false,
    null,
  ],
] as Array<[string, Array<Row>, Row, boolean, Array<Row> | null]>)(
  'High: applyVersioned: %s (bug: a row older than the one held replaces it (a card jumps back to an old status), or a row that does not belong in the list stays in it)',
  (_name, list, row, keep, expected) => {
    expect(applyVersioned(list, row, keep)).toEqual(expected);
  },
);

/** A read the test finishes by hand. */
const held = <Data>(): {
  promise: () => Promise<Data>;
  answer: (data: Data) => void;
  fail: () => void;
} => {
  const { promise: pending, release: answer, fail: rejectPending } = heldGate<Data>();
  return { promise: async () => pending, answer, fail: () => rejectPending(new Error('down')) };
};

const append = (state: Array<string>, push: string): Array<string> => [...state, push];

test('High: a superseded read finishing does not clear or delete the live read’s queue (bug: a read that was superseded (cancelRefetch plus a refetch on reconnect or focus makes overlapping reads routine) finishes and clears or deletes the queue the live read is still holding, so a push that landed during the live read is lost when its answer arrives)', async () => {
  const client = new QueryClient();
  const queues = createPushQueues<string>();
  const first = held<Array<string>>();
  const second = held<Array<string>>();
  const firstRead = queues.read(client, 'k', first.promise, append);
  const secondRead = queues.read(client, 'k', second.promise, append);

  queues.offer(client, 'k', 'during-both');
  first.answer(['old']);
  await firstRead;
  queues.offer(client, 'k', 'after-first-finished');
  second.answer(['new']);

  expect(await secondRead).toEqual(['new', 'during-both', 'after-first-finished']);
});

test("High: a read that fails leaves no queue behind, and the next read starts empty (bug: the queue is only emptied when a read succeeds, so pushes held by a read that failed are replayed over the next read's answer (which already includes them) and can undo a newer state)", async () => {
  const client = new QueryClient();
  const queues = createPushQueues<string>();
  const failing = held<Array<string>>();
  const failed = queues.read(client, 'k', failing.promise, append);
  queues.offer(client, 'k', 'held-by-the-failed-read');
  failing.fail();
  await expect(failed).rejects.toThrow('down');

  // nothing is reading now: a push is not held for a later read
  queues.offer(client, 'k', 'between-reads');
  const next = held<Array<string>>();
  const nextRead = queues.read(client, 'k', next.promise, append);
  next.answer(['fresh']);
  expect(await nextRead).toEqual(['fresh']);
});

test("High: starting a read empties what an unfinished read was holding (bug: a read started while an earlier one never finished keeps the earlier one's pushes, which the new read's answer already holds)", async () => {
  const client = new QueryClient();
  const queues = createPushQueues<string>();
  const stuck = held<Array<string>>();
  void queues.read(client, 'k', stuck.promise, append);
  queues.offer(client, 'k', 'before-the-new-read');

  const next = held<Array<string>>();
  const nextRead = queues.read(client, 'k', next.promise, append);
  queues.offer(client, 'k', 'after');
  next.answer(['fresh']);
  expect(await nextRead).toEqual(['fresh', 'after']);
});
