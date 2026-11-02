import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { isBoardPush } from '../logic/state';
import { applyBoardPush, boardKeys } from './cache';

/**
 * Keeps the board live: a `task`, `taskTodo`, `taskTodoRemoved` or `boardPlan` rowUpdated goes into
 * every board the page holds, and every open that follows a gap re-reads them over GET, so a push
 * missed while the socket was down never leaves the board stale.
 */
export const useBoardSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message !== null && isBoardPush(message)) {
        applyBoardPush(client, message);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: boardKeys.all }));
      }
    },
  });
};
