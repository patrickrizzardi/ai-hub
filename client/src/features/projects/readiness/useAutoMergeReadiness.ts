import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

import type { AutoMergeReadiness } from '@shared/validation/AutoMergeReadiness';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';

export const READINESS_STALE_MS = 60_000;

export const readinessKey = (projectId: number) =>
  ['library', 'projects', projectId, 'auto-merge-readiness'] as const;

export const useAutoMergeReadiness = (
  projectId: number,
): UseQueryResult<AutoMergeReadiness, ApiError> => {
  const request = useRequest();
  return useQuery<AutoMergeReadiness, ApiError>({
    queryKey: readinessKey(projectId),
    staleTime: READINESS_STALE_MS,
    queryFn: async () =>
      request<AutoMergeReadiness>('GET', `/projects/${projectId}/auto-merge-readiness`),
  });
};
