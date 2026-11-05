import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { swapPicks, swapToolchain, toolchainKeys } from './cache';

/**
 * Keeps the toolchains live on every page (the app shell holds it, so the Settings sidebar's
 * failed count moves too): a pushed toolchain row (an install starting, finishing or failing, a
 * version's files removed, the projects that pick a version) lands on its card, and a pushed set of
 * a project's picks on its tab. Every open after a gap reads them all again over GET.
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
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: toolchainKeys.all }));
      }
    },
  });
};
