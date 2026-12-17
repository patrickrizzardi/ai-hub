import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';
import type { PauseAllState } from '@shared/validation/PauseAll';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { readRowUpdated } from '../../library/api/rowUpdated';
import { useGatedSocket } from '../../library/api/useGatedSocket';
import { useSocketKeptQuery } from '@/lib/socketGate';

/*
 * The owner-wide state (server/transport/http/pauseAll.ts): GET /pause-all reads it on page load and
 * after every reconnect, and the server pushes it as a `pauseAll` rowUpdated at every step (when a
 * hold begins, as each run ends, when it is lifted, and as runs start or messages are held), so the
 * bar's counts rise live. The writes (Pause all, Stop all, Kill all, Resume all) are
 * `useAllControl` in features/agentControls.
 */

export const pauseAllKey = ['pauseAll'] as const;

export const usePauseAll = (): UseQueryResult<PauseAllState, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('pauseAll');
  return useQuery({
    queryKey: pauseAllKey,
    queryFn: async () => request<PauseAllState>('GET', '/pause-all'),
    ...kept,
  });
};

/** Keeps the state live on every page (the app shell holds it). */
export const usePauseAllSocket = (): void => {
  const client = useQueryClient();
  useGatedSocket('pauseAll', {
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'pauseAll') {
        client.setQueryData<PauseAllState>(pauseAllKey, message.row);
      }
    },
    onOpen: ({ reconnected }) => {
      if (reconnected) {
        inBackground(client.invalidateQueries({ queryKey: pauseAllKey }));
      }
    },
  });
};
