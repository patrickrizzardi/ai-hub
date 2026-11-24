import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';
import type { PauseAllState } from '@shared/validation/PauseAll';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { readRowUpdated } from '../../library/api/rowUpdated';
import { useReconnectingSocket } from '../../library/api/useReconnectingSocket';
import type { SessionView } from '../../sessions/api/types';

/*
 * The owner's Pause all and Resume all (server/transport/http/pauseAll.ts): GET /pause-all reads
 * the state on page load and after every reconnect, each write answers the fresh state, and the
 * server pushes it as a `pauseAll` rowUpdated at every step (when the pause begins, as each run
 * ends, when it is lifted, and as runs start or messages are held), so the bar's counts rise live.
 */

export const pauseAllKey = ['pauseAll'] as const;

export const usePauseAll = (): UseQueryResult<PauseAllState, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: pauseAllKey,
    queryFn: async () => request<PauseAllState>('GET', '/pause-all'),
  });
};

/** Keeps the state live on every page (the app shell holds it). */
export const usePauseAllSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'pauseAll') {
        client.setQueryData<PauseAllState>(pauseAllKey, message.row);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: pauseAllKey }));
      }
    },
  });
};

const useWrite = (path: string): UseMutationResult<PauseAllState, ApiError, undefined> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => request<PauseAllState>('POST', path),
    onSuccess: (state) => client.setQueryData<PauseAllState>(pauseAllKey, state),
    // a pause that held but could not interrupt every run cleanly answers an error: the bar must
    // show what the server holds, not what the click expected
    onError: async () => client.invalidateQueries({ queryKey: pauseAllKey }),
  });
};

/** Pause all: interrupts every running step; the answer comes once every run has ended. */
export const usePauseAllNow = (): UseMutationResult<PauseAllState, ApiError, undefined> =>
  useWrite('/pause-all/pause');

/** Resume all: hands every held message over, in order. */
export const useResumeAllNow = (): UseMutationResult<PauseAllState, ApiError, undefined> =>
  useWrite('/pause-all/resume');

/**
 * The agents whose run is still open while Pause all is stopping them, by id, once each. Read
 * again whenever the count of runs still open changes, so the list shrinks as the bar's count rises.
 */
export const useStillStopping = (
  enabled: boolean,
  running: number,
): UseQueryResult<ReadonlyArray<number>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: [...pauseAllKey, 'stillStopping', running],
    queryFn: async () => {
      const sessions = await request<Array<SessionView>>('GET', '/sessions');
      const agentIds = sessions
        .filter((session) => session.state !== 'idle')
        .flatMap((session) => (session.agentId === null ? [] : [session.agentId]));
      return [...new Set(agentIds)];
    },
    enabled,
    placeholderData: keepPreviousData,
  });
};
