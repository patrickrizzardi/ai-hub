import { QueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import { expect, test } from 'bun:test';

import { waitingCard } from '../testServer';
import { inboxKeys } from './cache';
import { applyPushedTask, settleWaitingRead } from './waitingCache';

// Bug: a card that starts or stops waiting while the first read of the waiting list is in flight is
// overwritten by that read's older answer (the parked "push-during-load race"), so the Inbox misses
// an approval request or keeps one the owner already answered. Tier: High (the cache that merges
// pushes with GET answers).
test('pushes that land while the waiting list is being read survive its answer', async () => {
  const client = new QueryClient();
  let answer: (rows: Array<TaskView>) => void = () => undefined;
  const read = client.fetchQuery({
    queryKey: inboxKeys.waiting,
    queryFn: async () =>
      settleWaitingRead(client, await new Promise<Array<TaskView>>((r) => (answer = r))),
  });

  // one card begins waiting, and another (already in the answer) is answered meanwhile
  applyPushedTask(client, waitingCard({ id: 7, version: 1 }));
  applyPushedTask(
    client,
    waitingCard({ id: 5, version: 3, status: 'inProgress', blockedBy: null, blockedReason: null }),
  );
  answer([waitingCard({ id: 5, version: 2 }), waitingCard({ id: 4, version: 2 })]);

  const rows = await read;
  expect(rows.map((row) => row.id).sort()).toEqual([4, 7]);
  expect(client.getQueryData(inboxKeys.waiting)).toEqual(rows);

  // the queue was spent: a later read does not replay the same pushes over a newer answer
  expect(
    settleWaitingRead(client, [waitingCard({ id: 5, version: 4 })]).map((row) => row.id),
  ).toEqual([5]);
});
