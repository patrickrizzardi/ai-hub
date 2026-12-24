import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

import type { SessionPulls } from '@shared/validation/SessionPulls';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';

export const sessionPullsKeyPrefix = ['sessions', 'pulls'] as const;

export const sessionPullKeys = {
  ofSession: (sessionId: string) => [...sessionPullsKeyPrefix, sessionId] as const,
};

export const SESSION_PULLS_STALE_MS = 60_000;

export const useSessionPulls = (sessionId: string): UseQueryResult<SessionPulls, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionPullKeys.ofSession(sessionId),
    staleTime: SESSION_PULLS_STALE_MS,
    refetchOnWindowFocus: false,
    queryFn: async () => request<SessionPulls>('GET', `/sessions/${sessionId}/pulls`),
  });
};
