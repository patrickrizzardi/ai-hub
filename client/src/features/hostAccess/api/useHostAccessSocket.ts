import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { hostKeys, swapCommand } from './cache';

/**
 * Keeps the command log live on every page (the app shell holds it): a command that begins, ends
 * or is interrupted arrives as a pushed row and lands in the log and in its opened view. Servers
 * and the SSH switch have no push, so every open after a gap reads them, the log and every agent's
 * grants again over GET.
 */
export const useHostAccessSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'hostCommand') {
        swapCommand(client, message.row);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: hostKeys.all }));
      }
    },
  });
};
