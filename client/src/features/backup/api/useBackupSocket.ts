import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { backupKey, swapBackup } from './cache';

/**
 * Keeps the backup's last run live on every page (the app shell holds it): the hub pushes the whole
 * view, to the admin only, whenever a run starts or ends. Every open after a gap reads it again over GET.
 */
export const useBackupSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'backup') {
        swapBackup(client, message.row);
      }
    },
    onOpen: ({ reconnected }) => {
      if (reconnected) {
        inBackground(client.invalidateQueries({ queryKey: backupKey }));
      }
    },
  });
};
