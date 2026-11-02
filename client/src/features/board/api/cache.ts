import type { QueryClient } from '@tanstack/react-query';
import type { BoardView } from '@shared/validation/Board';

import { inBackground } from '@/lib/background';
import { createPushQueues } from '@/lib/liveCache';

import type { Request } from '../../library/api/http';
import type { BoardPush, BoardScope } from '../logic/state';
import { applyPush, scopeFromId, scopeId, scopeQuery } from '../logic/state';

/** Every key the board caches under; one place, so a swap and a fetch never disagree. */
export const boardKeys = {
  all: ['board'] as const,
  /** The boards themselves: one entry per scope, each holding cards, plans and steps. */
  boards: ['board', 'scope'] as const,
  scope: (scope: BoardScope) => ['board', 'scope', scopeId(scope)] as const,
  history: (taskId: number) => ['board', 'history', taskId] as const,
  gate: ['board', 'gate'] as const,
};

/**
 * The pushes that arrive while a board is being read, by client and then by scope. A read answered
 * after a push was built before it, and would put the older rows back over the newer; so a push
 * during a read waits here and is laid over the answer when it lands.
 */
const queues = createPushQueues<BoardPush>();

/**
 * Reads one board over GET. Pushes that arrive before the answer are queued and laid over it, so
 * a push that lands mid-read is never lost to a response built before it.
 */
export const loadBoard = async (
  client: QueryClient,
  scope: BoardScope,
  request: Request,
): Promise<BoardView> =>
  queues.read(
    client,
    scopeId(scope),
    async () => request<BoardView>('GET', `/board${scopeQuery(scope)}`),
    (state, push) => applyPush(state, scope, push),
  );

/**
 * Lays a pushed or answered row over every board the client holds. A board being read right now
 * queues it for when its answer lands; a board that has rows takes it at once.
 */
export const applyBoardPush = (client: QueryClient, push: BoardPush): void => {
  for (const query of client.getQueryCache().findAll({ queryKey: boardKeys.boards })) {
    const [, , id] = query.queryKey;
    const scope = typeof id === 'string' ? scopeFromId(id) : null;
    if (scope === null) {
      continue;
    }
    queues.offer(client, scopeId(scope), push);
    const held = client.getQueryData<BoardView>(query.queryKey);
    if (held !== undefined) {
      client.setQueryData<BoardView>(query.queryKey, applyPush(held, scope, push));
    }
  }
  if (push.kind === 'task') {
    // a status change adds a line to the card's history
    inBackground(client.invalidateQueries({ queryKey: boardKeys.history(push.row.id) }));
  }
};
