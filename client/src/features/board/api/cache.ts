import type { QueryClient } from '@tanstack/react-query';
import type { BoardView } from '@shared/validation/Board';

import { inBackground } from '@/lib/background';

import type { Request } from '../../library/api/http';
import type { BoardPush, BoardScope } from '../logic/state';
import { applyPush, scopeFromId, scopeId, scopeQuery, settleLoad } from '../logic/state';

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
 * during a read waits here and is laid over the answer when it lands (settleLoad).
 */
const waiting = new WeakMap<QueryClient, Map<string, Array<BoardPush>>>();

const queuesOf = (client: QueryClient): Map<string, Array<BoardPush>> => {
  const held = waiting.get(client);
  if (held !== undefined) {
    return held;
  }
  const made = new Map<string, Array<BoardPush>>();
  waiting.set(client, made);
  return made;
};

/**
 * Reads one board over GET. Pushes that arrive before the answer are queued and laid over it, so
 * a push that lands mid-read is never lost to a response built before it.
 */
export const loadBoard = async (
  client: QueryClient,
  scope: BoardScope,
  request: Request,
): Promise<BoardView> => {
  const queues = queuesOf(client);
  const id = scopeId(scope);
  // whatever arrived before this read was sent is in what the hub answers
  queues.set(id, []);
  try {
    const loaded = await request<BoardView>('GET', `/board${scopeQuery(scope)}`);
    return settleLoad(loaded, scope, queues.get(id) ?? []);
  } finally {
    queues.delete(id);
  }
};

/**
 * Lays a pushed or answered row over every board the client holds. A board being read right now
 * queues it for when its answer lands; a board that has rows takes it at once.
 */
export const applyBoardPush = (client: QueryClient, push: BoardPush): void => {
  const queues = queuesOf(client);
  for (const query of client.getQueryCache().findAll({ queryKey: boardKeys.boards })) {
    const [, , id] = query.queryKey;
    const scope = typeof id === 'string' ? scopeFromId(id) : null;
    if (scope === null) {
      continue;
    }
    queues.get(scopeId(scope))?.push(push);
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
