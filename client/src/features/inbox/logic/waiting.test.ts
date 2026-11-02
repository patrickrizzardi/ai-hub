import type { TaskView } from '@shared/validation/Board';
import { expect, test } from 'bun:test';

import { waitingCard } from '../testServer';
import { applyTask, applyToInbox, settleLoad } from './waiting';

const at = (minutes: number): string =>
  new Date(Date.parse('2026-11-01T12:00:00.000Z') + minutes * 60_000).toISOString();

const card = (id: number, version: number, over: Partial<TaskView> = {}): TaskView =>
  waitingCard({ id, version, statusChangedAt: at(id), ...over });

const left = (id: number, version: number): TaskView =>
  card(id, version, { status: 'inProgress', blockedBy: null, blockedReason: null });

const ids = (list: ReadonlyArray<TaskView>): Array<number> => list.map((row) => row.id);

// Bug: the Inbox shows a card as waiting after it moved on (the owner approves a ghost), misses one
// that just began waiting, or lists it twice; a late frame also puts an older version back over a
// newer write. Tier: High (the cache reducer that decides what the owner is asked to answer).
test('a card enters the waiting list newest first, replaces itself, and leaves when it stops waiting', () => {
  const none: Array<TaskView> = [];
  const two = applyTask(applyTask(none, card(1, 1)), card(2, 1));
  expect(ids(two)).toEqual([2, 1]);

  const replaced = applyTask(two, card(1, 2, { blockedReason: 'A new question.' }));
  expect(ids(replaced)).toEqual([2, 1]);
  expect(replaced.find((row) => row.id === 1)?.blockedReason).toBe('A new question.');

  // blocked on the lead is not the owner's to answer, and neither is any other status
  expect(ids(applyTask(two, card(2, 2, { blockedBy: 'lead' })))).toEqual([1]);
  expect(ids(applyTask(two, left(2, 2)))).toEqual([1]);

  // a card that was never waiting and is not now changes nothing
  expect(ids(applyTask(two, left(9, 1)))).toEqual([2, 1]);
});

test('a frame older than the card held is dropped, in either direction', () => {
  const held = [card(1, 5, { blockedReason: 'Newest.' })];
  expect(applyTask(held, card(1, 4, { blockedReason: 'Older.' }))[0]?.blockedReason).toBe(
    'Newest.',
  );
  expect(ids(applyTask(held, left(1, 4)))).toEqual([1]);
  expect(ids(applyTask(held, left(1, 6)))).toEqual([]);
});

// Bug: a card pushed while the first GET is in flight is lost when the GET's older answer lands (the
// parked "push-during-load race"), so an approval request never shows or a decided one stays.
// Tier: High (the cache reducer).
test('pushes that landed during a read are replayed over its answer, and an older push loses to the answer', () => {
  const fetched = [card(1, 3), card(2, 3)];
  const settled = settleLoad(fetched, [
    card(3, 1),
    left(2, 4),
    card(1, 2, { blockedReason: 'Stale.' }),
  ]);
  expect(ids(settled)).toEqual([3, 1]);
  expect(settled.find((row) => row.id === 1)?.version).toBe(3);
});

// Bug: a card answered on the board or in another window silently vanishes from the list while its
// detail is open, leaving the owner a blank pane, or one the owner just rejected is also listed as
// "moved". Tier: High (the cache reducer).
test('a card that left without the owner answering it is kept as moved, and one that returns is not', () => {
  const state = { waiting: [card(1, 1)], answered: [] };
  const gone = applyToInbox(state, left(1, 2), at(30));
  expect(ids(gone.waiting)).toEqual([]);
  expect(gone.answered).toHaveLength(1);
  expect(gone.answered[0]).toMatchObject({
    outcome: 'moved',
    asked: { blockedReason: card(1, 1).blockedReason },
  });

  // the same frame again, after the owner's own answer was recorded, adds nothing
  expect(
    applyToInbox({ waiting: [], answered: gone.answered }, left(1, 2), at(31)).answered,
  ).toHaveLength(1);

  const back = applyToInbox({ waiting: gone.waiting, answered: gone.answered }, card(1, 3), at(32));
  expect(ids(back.waiting)).toEqual([1]);
  expect(back.answered).toEqual([]);
});
