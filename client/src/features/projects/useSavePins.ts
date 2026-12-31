import type { UseMutationResult } from '@tanstack/react-query';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { libraryKeys } from '../library/api/cache';
import type { ApiError } from '../library/api/http';
import { useRequest } from '../library/api/http';
import type { Project } from '../library/api/types';
import { withPinOrder } from './pinOrder';

const SAVE_PINS_KEY = ['projects', 'save-pins'] as const;

interface SaveContext {
  readonly saved: Array<Project> | undefined;
}

export const useSavePins = (): UseMutationResult<
  Array<Project>,
  ApiError,
  ReadonlyArray<number>,
  SaveContext
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationKey: SAVE_PINS_KEY,
    mutationFn: async (ids) => request<Array<Project>>('PUT', '/projects/pins', { ids }),
    onMutate: async (ids) => {
      await client.cancelQueries({ queryKey: libraryKeys.projects });
      const saved = client.getQueryData<Array<Project>>(libraryKeys.projects);
      client.setQueryData<Array<Project>>(libraryKeys.projects, (list) =>
        list === undefined ? list : withPinOrder(list, ids),
      );
      return { saved };
    },
    onError: async (_error, _ids, context) => {
      if (context?.saved !== undefined) {
        client.setQueryData<Array<Project>>(libraryKeys.projects, context.saved);
      }
      await client.invalidateQueries({ queryKey: libraryKeys.projects });
    },
    onSuccess: (rows) => {
      const lastOneInFlight = client.isMutating({ mutationKey: SAVE_PINS_KEY }) <= 1;
      if (lastOneInFlight) {
        client.setQueryData<Array<Project>>(libraryKeys.projects, rows);
      }
    },
  });
};
