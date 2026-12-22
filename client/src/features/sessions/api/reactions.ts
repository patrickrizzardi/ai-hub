import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ReactionAddBody, ReactionList, ReactionView } from '@shared/validation/Reaction';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { mergeReaction } from '../logic/reactions';
import { sessionKeys } from './keys';

export const useSessionReactions = (
  sessionId: string,
): UseQueryResult<ReadonlyArray<ReactionView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionKeys.reactions(sessionId),
    queryFn: async () => {
      const { reactions } = await request<ReactionList>('GET', `/sessions/${sessionId}/reactions`);
      return reactions;
    },
    refetchOnWindowFocus: false,
  });
};

export const swapReaction = (client: QueryClient, reaction: ReactionView): void => {
  client.setQueryData<ReadonlyArray<ReactionView>>(
    sessionKeys.reactions(reaction.sessionId),
    (held) => (held === undefined ? undefined : mergeReaction(held, reaction)),
  );
};

export const useAddReaction = (
  sessionId: string,
): UseMutationResult<ReactionView, ApiError, ReactionAddBody> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) =>
      request<ReactionView>('POST', `/sessions/${sessionId}/reactions`, body),
    onSuccess: (reaction) => swapReaction(client, reaction),
  });
};

export const useRemoveReaction = (): UseMutationResult<ReactionView, ApiError, ReactionView> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (reaction) => request<ReactionView>('DELETE', `/reactions/${reaction.id}`),
    onSuccess: (reaction) => swapReaction(client, reaction),
  });
};

export const useRetryReaction = (): UseMutationResult<ReactionView, ApiError, ReactionView> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (reaction) =>
      request<ReactionView>('POST', `/reactions/${reaction.id}/retry`),
    onSuccess: (reaction) => swapReaction(client, reaction),
  });
};
