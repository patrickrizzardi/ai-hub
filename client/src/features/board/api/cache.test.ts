import { QueryClient } from '@tanstack/react-query';
import type { BoardView } from '@shared/validation/Board';
import { expect, test } from 'bun:test';

import type { Request } from '../../library/api/http';
import { makeTask } from '../fixtures';
import type { BoardScope } from '../logic/state';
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
