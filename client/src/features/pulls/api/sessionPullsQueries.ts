import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

import type { SessionPulls } from '@shared/validation/SessionPulls';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';

export const sessionPullKeys = {
  ofSession: (sessionId: string) => ['sessions', 'pulls', sessionId] as const,
};

export const SESSION_PULLS_STALE_MS = 60_000;

/**
 * The open and draft pull requests a session, the sessions below it and its hand-off chain opened,
 * read from GitHub (GET /sessions/:id/pulls); the session header's PRs button.
 */
export const useSessionPulls = (sessionId: string): UseQueryResult<SessionPulls, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionPullKeys.ofSession(sessionId),
    staleTime: SESSION_PULLS_STALE_MS,
    refetchOnWindowFocus: false,
    queryFn: async () => request<SessionPulls>('GET', `/sessions/${sessionId}/pulls`),
  });
};
