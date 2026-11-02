import { QueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import { expect, test } from 'bun:test';

import { waitingCard } from '../testCards';
import { inboxKeys } from './cache';
import { applyPushedTask, loadWaiting, recordDecision } from './waitingCache';

/** A list read the test answers by hand. */
const heldRead = (): {
  read: (client: QueryClient) => Promise<Array<TaskView>>;
  answer: (rows: Array<TaskView>) => void;
} => {
  let answer: (rows: Array<TaskView>) => void = () => undefined;
  const pending = new Promise<Array<TaskView>>((resolve) => {
    answer = resolve;
  });
  return {
    read: async (client) =>
      client.fetchQuery({
        queryKey: inboxKeys.waiting,
        queryFn: async () => loadWaiting(client, async () => pending),
      }),
    answer,
  };
};

/** The owner's approval of `card`, answered with the card at `version`. */
const approval = (card: TaskView, version: number): Parameters<typeof recordDecision>[1] => ({
  asked: card,
  current: { ...card, status: 'inProgress', blockedBy: null, blockedReason: null, version },
  outcome: 'approved',
  note: null,
});

// Bug: a card that starts or stops waiting while the first read of the waiting list is in flight is
// overwritten by that read's older answer (the parked "push-during-load race"), so the Inbox misses
// an approval request or keeps one the owner already answered. Tier: High (the cache that merges
// pushes with GET answers).
test('pushes that land while the waiting list is being read survive its answer', async () => {
  const client = new QueryClient();
  const held = heldRead();
  const read = held.read(client);

  // one card begins waiting, and another (already in the answer) is answered meanwhile
  applyPushedTask(client, waitingCard({ id: 7, version: 1 }));
  applyPushedTask(
    client,
    waitingCard({ id: 5, version: 3, status: 'inProgress', blockedBy: null, blockedReason: null }),
  );
  held.answer([waitingCard({ id: 5, version: 2 }), waitingCard({ id: 4, version: 2 })]);

  const rows = await read;
  expect(rows.map((row) => row.id).sort()).toEqual([4, 7]);
  expect(client.getQueryData(inboxKeys.waiting)).toEqual(rows);
});

// Bug: the owner approves a card while the list is being re-read; the read's answer, built before
// the approval, puts the approved card back as waiting. Tier: High (the owner's own writes go
// through the same race as everyone's pushes).
test('a decision made while the list is being read is replayed over the read’s older answer', async () => {
  const client = new QueryClient();
  const held = heldRead();
  const read = held.read(client);
  const asked = waitingCard({ id: 5, version: 2 });

  recordDecision(client, approval(asked, 3));
  held.answer([asked, waitingCard({ id: 4, version: 1 })]);

  expect((await read).map((row) => row.id)).toEqual([4]);
});

// Bug: the owner approves a card; the card is asked again (a newer waiting version) before the
// approval's response lands, and the slower response deletes the newer waiting card and records a
// decision that was never about it. Tier: High (the owner would lose a question an agent is
// waiting on).
test('a slow decision response cannot delete a newer waiting card', () => {
  const client = new QueryClient();
  const asked = waitingCard({ id: 5, version: 2 });
  const askedAgain = waitingCard({ id: 5, version: 6, blockedReason: 'A new question.' });
  client.setQueryData(inboxKeys.waiting, [askedAgain]);

  // the Inbox's "picks it back up" banner reads this: a slower answer was not recorded
  expect(recordDecision(client, approval(asked, 3))).toBe(false);

  const rows = client.getQueryData<Array<TaskView>>(inboxKeys.waiting) ?? [];
  expect(rows.map((row) => [row.id, row.version])).toEqual([[5, 6]]);
  expect(client.getQueryData(inboxKeys.answered)).toBeUndefined();
});

test('a decision that is the newest write takes the card off the list and into Decided', () => {
  const client = new QueryClient();
  const asked = waitingCard({ id: 5, version: 2 });
  client.setQueryData(inboxKeys.waiting, [asked, waitingCard({ id: 6, version: 1 })]);
  expect(recordDecision(client, approval(asked, 3))).toBe(true);
  expect(client.getQueryData<Array<TaskView>>(inboxKeys.waiting)?.map((row) => row.id)).toEqual([
    6,
  ]);
  expect(client.getQueryData<Array<{ asked: TaskView }>>(inboxKeys.answered)?.[0]?.asked.id).toBe(
    5,
  );
});
