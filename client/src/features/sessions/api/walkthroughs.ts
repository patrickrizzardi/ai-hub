import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { PressBody, WalkthroughList, WalkthroughView } from '@shared/validation/Walkthrough';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { sessionKeys } from './keys';

export const useSessionWalkthroughs = (
  sessionId: string,
): UseQueryResult<ReadonlyArray<WalkthroughView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.walkthroughs(sessionId),
    queryFn: async () => {
      const { walkthroughs } = await request<WalkthroughList>(
        'GET',
        `/sessions/${sessionId}/walkthroughs`,
      );
      return walkthroughs;
    },
    refetchOnWindowFocus: false,
  });
};

export const swapWalkthrough = (client: QueryClient, view: WalkthroughView): void => {
  for (const sessionId of view.sessionIds) {
    client.setQueryData<ReadonlyArray<WalkthroughView>>(
      sessionKeys.walkthroughs(sessionId),
      (held) => {
        if (held === undefined) {
          return undefined;
        }
        const known = held.some((item) => item.id === view.id);
        return known ? held.map((item) => (item.id === view.id ? view : item)) : [...held, view];
      },
    );
  }
};

export interface PressInput {
  readonly walkthroughId: string;
  readonly body: PressBody;
}

export const usePressWalkthrough = (): UseMutationResult<WalkthroughView, ApiError, PressInput> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ walkthroughId, body }) =>
      request<WalkthroughView>('POST', `/walkthroughs/${walkthroughId}/press`, body),
    onSuccess: (view) => swapWalkthrough(client, view),
  });
};

export const useRetryPress = (): UseMutationResult<WalkthroughView, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (pressId) =>
      request<WalkthroughView>('POST', `/walkthrough-presses/${pressId}/retry`),
    onSuccess: (view) => swapWalkthrough(client, view),
  });
};
