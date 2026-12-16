import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { BackupPatch, BackupView } from '@shared/validation/Backup';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { backupKey, swapBackup } from './cache';
import { useSocketKeptQuery } from '@/lib/socketGate';

/* Every backup read and write. Paths follow shared/validation/Backup.ts. */

/** The hub answers 403 to everyone but its admin; the client reads that as "show nothing". */
export const isNotAdmin = (error: ApiError | null): boolean => error?.status === 403;

/**
 * The backup settings and the last run (GET /backup). A 403 means the caller is not the hub admin:
 * it is not retried, and the next load or refetch asks again, so a changed answer replaces it.
 */
export const useBackup = (): UseQueryResult<BackupView, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('backup');
  return useQuery({
    queryKey: backupKey,
    queryFn: async () => request('GET', '/backup'),
    ...kept,
    retry: (failures, error) => !isNotAdmin(error) && failures < 1,
  });
};

/**
 * Saves the fields the patch names (null clears one) and answers the whole view, which replaces the
 * cached one. `gcTime: 0` because the patch can hold a key: the finished mutation leaves memory with
 * the form that made it. A refusal (400) throws an ApiError whose `issues` name the fields.
 */
export const useUpdateBackup = (): UseMutationResult<BackupView, ApiError, BackupPatch> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (patch) => request<BackupView>('PATCH', '/backup', patch),
    onSuccess: (backup) => {
      swapBackup(client, backup);
    },
    gcTime: 0,
  });
};
