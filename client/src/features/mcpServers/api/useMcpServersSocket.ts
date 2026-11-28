import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { mcpKeys, swapMcpServer } from './cache';

/**
 * Keeps the MCP servers live on every page (the app shell holds it): a server added, changed,
 * tested, or whose attached agents changed lands in the list. A delete is not pushed (the page
 * that deletes drops it itself). Every open after a gap reads the list again over GET.
 */
export const useMcpServersSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'mcpServer') {
        swapMcpServer(client, message.row);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: mcpKeys.all }));
      }
    },
  });
};
