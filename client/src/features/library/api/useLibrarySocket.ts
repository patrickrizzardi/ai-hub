import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { applyRowUpdated, libraryKeys } from './cache';
import { readRowUpdated } from './rowUpdated';
import { useReconnectingSocket } from './useReconnectingSocket';

const shellKeptLists: ReadonlySet<unknown> = new Set([
  libraryKeys.agents[1],
  libraryKeys.projects[1],
]);

export const useLibrarySocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message !== null) {
        inBackground(applyRowUpdated(client, message));
      }
    },
    onOpen: ({ reconnected }) => {
      inBackground(
        client.invalidateQueries({
          queryKey: libraryKeys.all,
          ...(reconnected
            ? {}
            : { predicate: ({ queryKey }): boolean => !shellKeptLists.has(queryKey[1]) }),
        }),
      );
    },
  });
};
