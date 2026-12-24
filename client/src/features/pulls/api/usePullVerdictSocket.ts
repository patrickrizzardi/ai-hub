import { useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import { pullListKeys } from './pullListQueries';
import { applyPullPush } from './pullPushCache';
import { applyPullVerdict } from './pullVerdictCache';
import { sessionPullsKeyPrefix } from './sessionPullsQueries';

/**
 * Keeps the pull lists' verdicts live on every page that shows them (the app shell holds it): the
 * hub's sweep stores a verdict while nobody has the list open, and pushes it. Every open reads
 * the lists that are on screen again over GET, so a push missed while the socket was down changes
 * nothing for good.
 */
export const usePullVerdictSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'pullVerdict') {
        applyPullVerdict(client, message.row);
      }
      if (message?.kind === 'pull') {
        applyPullPush(client, message.row);
      }
    },
    onOpen: () => {
      inBackground(client.invalidateQueries({ queryKey: pullListKeys.all }));
      inBackground(client.invalidateQueries({ queryKey: sessionPullsKeyPrefix }));
    },
  });
};
