import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { refreshMissing, swapPicks, swapToolchain, toolchainKeys } from './cache';

/**
 * Keeps the toolchains live on every page (the app shell holds it, so the Settings sidebar's
 * failed count moves too): a pushed toolchain row (an install starting, finishing or failing, a
 * version's files removed, the projects that pick a version) lands on its card, and a pushed set of
 * a project's picks on its tab (and a new read of what its repo is missing). Every open after a gap reads them all again over GET.
 */
export const useToolchainsSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'toolchain') {
        swapToolchain(client, message.row);
      } else if (message?.kind === 'projectToolchains') {
        swapPicks(client, message.row);
        inBackground(refreshMissing(client, message.row.projectId));
      }
    },
    onOpen: () => {
      inBackground(client.invalidateQueries({ queryKey: toolchainKeys.all }));
    },
  });
};
