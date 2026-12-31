import type { UseMutationResult } from '@tanstack/react-query';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { swapSessionView } from './cache';
import type { SessionBulkRetireResult } from './types';

export interface BulkRetire {
  readonly ids: ReadonlyArray<string>;
  readonly retired: boolean;
}

export const useBulkRetireSessions = (): UseMutationResult<
  SessionBulkRetireResult,
  ApiError,
  BulkRetire
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ ids, retired }) =>
      request<SessionBulkRetireResult>('PATCH', '/sessions', { ids, retired }),
    onSuccess: ({ changed }) => {
      for (const view of changed) {
        swapSessionView(client, view);
      }
    },
  });
};
