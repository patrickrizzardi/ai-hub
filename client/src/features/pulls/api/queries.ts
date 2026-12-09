import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { DoorVerdictView } from '@shared/validation/DoorVerdict';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { Wire } from '../../library/api/types';

export type DoorVerdict = Wire<DoorVerdictView>;

export const doorVerdictKeys = {
  ofPull: (projectId: number, prNumber: number) =>
    ['library', 'pulls', projectId, prNumber, 'door-verdicts'] as const,
};

export const useStoredDoorVerdicts = (
  projectId: number,
  prNumber: number,
  enabled = true,
): UseQueryResult<Array<DoorVerdict>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: doorVerdictKeys.ofPull(projectId, prNumber),
    enabled,
    queryFn: async () =>
      request<Array<DoorVerdict>>('GET', `/projects/${projectId}/pulls/${prNumber}/door-verdicts`),
    retry: (count, error) => error.status !== 404 && count < 2,
  });
};

export const useComputeDoorVerdict = (
  projectId: number,
  prNumber: number,
): UseMutationResult<DoorVerdict, ApiError, void> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      request<DoorVerdict>('GET', `/projects/${projectId}/pulls/${prNumber}/door-verdict`),
    onSuccess: (verdict) => {
      client.setQueryData<Array<DoorVerdict>>(
        doorVerdictKeys.ofPull(projectId, prNumber),
        (held = []) => [verdict, ...held.filter((row) => row.headSha !== verdict.headSha)],
      );
    },
  });
};
