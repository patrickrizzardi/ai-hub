import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LibraryChangeDetail, LibraryChangeEntry } from '@shared/validation/LibraryChange';

import { libraryKeys } from '@/features/library/api/cache';
import { inBackground } from '@/lib/background';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { inboxKeys, swapChange } from './cache';

/* Every Inbox read and write. Paths follow server/transport/http/libraryChanges.ts. */

/** Every library change request, newest first; the page splits it into waiting and decided. */
export const useChanges = (): UseQueryResult<Array<LibraryChangeEntry>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.list,
    queryFn: async () => request('GET', '/library-changes?status=all'),
  });
};

/** One request whole: both texts, the item as it is now, and whether an approval would be refused. */
export const useChange = (id: number | null): UseQueryResult<LibraryChangeDetail, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.detail(id ?? 0),
    queryFn: async () => request('GET', `/library-changes/${id}`),
    enabled: id !== null,
  });
};

/**
 * Which of the waiting requests an approval would refuse. The list entry cannot say (staleness is
 * worked out against the item as it is now), so each waiting request is read whole, under the
 * key the detail pane reads, which is then already held when one is opened.
 */
export const useStaleIds = (ids: ReadonlyArray<number>): ReadonlySet<number> => {
  const request = useRequest();
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: inboxKeys.detail(id),
      queryFn: async () => request<LibraryChangeDetail>('GET', `/library-changes/${id}`),
    })),
    combine: (results) =>
      new Set(results.flatMap((result) => (result.data?.stale === true ? [result.data.id] : []))),
  });
};

/** How many requests wait on the user: the top bar's badge. Zero until the list is read. */
export const usePendingCount = (): number => {
  const { data } = useChanges();
  return data?.filter((entry) => entry.status === 'pending').length ?? 0;
};

export interface Decision {
  readonly id: number;
  readonly how: 'approve' | 'reject';
  /** The owner's reason, sent with a rejection. */
  readonly note?: string;
}

/**
 * Approves or rejects a request. The answer is the request whole and is swapped into the cache;
 * a refusal (decided or replaced already, stale, a name taken, an apply that failed) re-reads the
 * request and the list, so what shows is what the server holds, and the error carries the reason.
 */
export const useDecideChange = (): UseMutationResult<LibraryChangeDetail, ApiError, Decision> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, how, note }) =>
      request<LibraryChangeDetail>(
        'POST',
        `/library-changes/${id}/${how}`,
        how === 'reject' ? { note } : undefined,
      ),
    onSuccess: (detail) => {
      swapChange(client, detail);
      // a deleted item has no row the server pushes: the Library's lists read again
      if (detail.operation === 'delete' && detail.status === 'approved') {
        inBackground(client.invalidateQueries({ queryKey: libraryKeys.all }));
      }
    },
    onError: (_error, { id }) => {
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.detail(id) }));
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.list }));
    },
  });
};
