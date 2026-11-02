import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { applyPushedEntry, inboxKeys } from './cache';
import { applyPushedTask } from './waitingCache';

/**
 * Keeps the Inbox live on every page, since the top bar's badge shows on all of them: a
 * `libraryChange` rowUpdated (a request an agent proposed, decided, replaced or failed to apply)
 * goes into the list, a `task` rowUpdated adds the card to the waiting cards or takes it off as it
 * enters or leaves blocked on the owner, and every open that follows a gap re-reads the Inbox over
 * GET, so a push missed while the socket was down never leaves it stale.
 */
export const useInboxSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'libraryChange') {
        applyPushedEntry(client, message.row);
      }
      if (message?.kind === 'task') {
        applyPushedTask(client, message.row);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: inboxKeys.all }));
      }
    },
  });
};
