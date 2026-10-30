import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { applyRowUpdated, libraryKeys } from './cache';
import { readRowUpdated } from './rowUpdated';
import { useReconnectingSocket } from './useReconnectingSocket';

/**
 * Keeps the Library's cache live: each rowUpdated message swaps its fresh row in, and every open
 * that follows a failed or closed attempt re-reads the library over GET, so a message missed while
 * the socket was down (or never up) never leaves the page stale. A first attempt that opens at
 * once re-reads nothing: the page just loaded it.
 */
export const useLibrarySocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message !== null) {
        inBackground(applyRowUpdated(client, message));
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: libraryKeys.all }));
      }
    },
  });
};
