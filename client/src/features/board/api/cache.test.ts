import { QueryClient } from '@tanstack/react-query';
import type { BoardView } from '@shared/validation/Board';
import { expect, test } from 'bun:test';

import type { Request } from '../../library/api/http';
import { makeTask } from '../fixtures';
import { makeTodo } from '../fixtures';
import type { BoardPush, BoardScope } from '../logic/state';
import { applyBoardPush, boardKeys, loadBoard } from './cache';

const scope: BoardScope = { kind: 'all' };

/** A request whose answer the test holds back until it says so. */
const heldRequest = (answer: BoardView): { request: Request; release: () => void } => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = (async () => {
    await gate;
    return answer;
  }) as Request;
  return { request, release };
};

const read = async (client: QueryClient, request: Request): Promise<BoardView> =>
  client.fetchQuery({
    queryKey: boardKeys.scope(scope),
    queryFn: async () => loadBoard(client, scope, request),
    staleTime: 0,
  });

// Bug (parked ledger, "push-during-load race"): a rowUpdated that lands while the first GET is
// pending is lost, because the cache has nothing to apply it to and the answer was built before
// it; the card shows its old status until the next push. Tier: High (the data race this cache is
// built to close).
test('a push that lands while the first read is out shows in the board that read produces', async () => {
  const client = new QueryClient();
  const old = makeTask(1, { status: 'queued', version: 1 });
  const { request, release } = heldRequest({ plans: [], tasks: [old], todos: [] });
  const loading = read(client, request);

  applyBoardPush(client, {
    kind: 'task',
    row: makeTask(1, { status: 'inProgress', version: 2 }),
  });
  release();
  const board = await loading;
  expect(board.tasks.map((task) => [task.id, task.status, task.version])).toEqual([
    [1, 'inProgress', 2],
  ]);
});

// Bug: a push that lands during a re-read of a board already on screen waits for the read, so the
// card shows its old status until the answer arrives, or the older answer then puts it back.
// Tier: High (the same push-during-load race, on the re-read path).
test('a push during a re-read lands on the board at once and survives the older answer', async () => {
  const client = new QueryClient();
  const first = heldRequest({ plans: [], tasks: [makeTask(1, { version: 1 })], todos: [] });
  const firstRead = read(client, first.request);
  first.release();
  await firstRead;

  const second = heldRequest({
    plans: [],
    tasks: [makeTask(1, { status: 'queued', version: 2 })],
    todos: [],
  });
  const again = read(client, second.request);
  applyBoardPush(client, {
    kind: 'task',
    row: makeTask(1, { status: 'inReview', version: 3 }),
  });
  expect(client.getQueryData<BoardView>(boardKeys.scope(scope))?.tasks[0]?.status).toBe('inReview');
  second.release();
  expect((await again).tasks[0]?.status).toBe('inReview');
});

// Bug: pushes held during a read are laid over its answer wrongly: an older push undoes the answer,
// a newer one is lost, or a step removed after the answer was built comes back. Tier: High (what
// every board shows after a load passes through this replay).
test('pushes held during a read are laid over its answer in order, and older ones are dropped', async () => {
  const client = new QueryClient();
  const { request, release } = heldRequest({
    plans: [],
    tasks: [
      makeTask(1, { status: 'queued', version: 2 }),
      makeTask(2, { status: 'backlog', version: 5 }),
    ],
    todos: [makeTodo(10, 1)],
  });
  const loading = read(client, request);
  const pushes: Array<BoardPush> = [
    // newer than the answer: wins
    { kind: 'task', row: makeTask(1, { status: 'inProgress', version: 3 }) },
    // older than the answer: dropped
    { kind: 'task', row: makeTask(2, { status: 'queued', version: 4 }) },
    // a step removed after the answer was built: removed again
    { kind: 'taskTodoRemoved', row: { id: 10, taskId: 1 } },
    // a card created after the answer was built
    { kind: 'task', row: makeTask(3) },
  ];
  for (const push of pushes) {
    applyBoardPush(client, push);
  }
  release();
  const board = await loading;
  expect(board.tasks.map((task) => [task.id, task.status])).toEqual([
    [1, 'inProgress'],
    [2, 'backlog'],
    [3, 'backlog'],
  ]);
  expect(board.todos).toEqual([]);
});
