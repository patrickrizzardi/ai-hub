import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { appendCommandOutput, hostKeys, swapCommand, swapServer, swapSshAccess } from './cache';

/**
 * Keeps server access live on every page (the app shell holds it): a command that begins, ends or
 * is interrupted lands in the log and in its opened view, the output of one that runs is appended to
 * its opened view as it arrives, a server added or changed lands in the
 * servers list, and an agent's grant made, replaced or revoked lands in its Tools tab. The SSH
 * switch has no push. Every open after a gap reads all of it again over GET.
 */
export const useHostAccessSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'hostCommand') {
        swapCommand(client, message.row);
      } else if (message?.kind === 'hostCommandOutput') {
        appendCommandOutput(client, message.row);
      } else if (message?.kind === 'server') {
        swapServer(client, message.row);
      } else if (message?.kind === 'sshAccess') {
        swapSshAccess(client, message.row);
      } else if (message?.kind === 'libraryChange' && message.row.kind === 'sshAccess') {
        // the request's chat card reads its session's list again: the push is the list shape
        const { proposerSessionId } = message.row;
        if (proposerSessionId !== null) {
          inBackground(
            client.invalidateQueries({ queryKey: hostKeys.sessionRequests(proposerSessionId) }),
          );
        }
      }
    },
    onOpen: () => {
      inBackground(client.invalidateQueries({ queryKey: hostKeys.all }));
    },
  });
};
