import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HubSuggestionViewSchema } from '@shared/validation/HubSuggestion';
import type { HubSuggestionView } from '@shared/validation/HubSuggestion';
import * as v from 'valibot';

import { ApiError, useRequest } from '../../library/api/http';
import { useSocketKeptQuery } from '@/lib/socketGate';
import { applySuggestion, suggestionKeys } from './suggestionCache';

/* The Hub suggestions tab's read and its two writes. Paths follow server/transport/http/hubSuggestions.ts. */

/** Every suggestion, newest first; pushes keep it current (useInboxSocket). */
export const useSuggestions = (): UseQueryResult<Array<HubSuggestionView>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: suggestionKeys.list,
    queryFn: async () => request('GET', '/hub-suggestions'),
    ...kept,
  });
};

const ConflictSchema = v.object({ error: v.string(), current: HubSuggestionViewSchema });

/** The suggestion a 409 carries, when the failure is a suggestion's conflict. */
export const suggestionConflict = (error: unknown): HubSuggestionView | null => {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return null;
  }
  const parsed = v.safeParse(ConflictSchema, error.body);
  return parsed.success ? parsed.output.current : null;
};

const layConflict = (client: QueryClient, error: unknown): void => {
  const current = suggestionConflict(error);
  if (current !== null) {
    applySuggestion(client, current);
  }
};

export type SuggestionMove =
  | { readonly suggestion: HubSuggestionView; readonly to: 'open' }
  | {
      readonly suggestion: HubSuggestionView;
      readonly to: 'archived';
      /** The owner's reason, already trimmed: required to archive. */
      readonly reason: string;
    };

/**
 * Archives an open suggestion or reopens an archived one (PATCH /hub-suggestions/:id), at the
 * version the owner read. The answer is the suggestion whole and is laid over the list with no
 * refetch; a 409 lays the `current` it carries, and the error carries the message.
 */
export const useMoveSuggestion = (): UseMutationResult<
  HubSuggestionView,
  ApiError,
  SuggestionMove
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (move) =>
      request<HubSuggestionView>('PATCH', `/hub-suggestions/${move.suggestion.id}`, {
        status: move.to,
        version: move.suggestion.version,
        ...(move.to === 'archived' ? { reason: move.reason } : {}),
      }),
    onSuccess: (suggestion) => applySuggestion(client, suggestion),
    onError: (error) => layConflict(client, error),
  });
};

export interface SuggestionCardRequest {
  readonly suggestion: HubSuggestionView;
  readonly projectId: number;
}

/**
 * Makes a card on a project's board from an open suggestion (POST /hub-suggestions/:id/card), at the
 * version the owner read. The answer is the suggestion, filed, laid over the list with no refetch.
 */
export const useMakeCard = (): UseMutationResult<
  HubSuggestionView,
  ApiError,
  SuggestionCardRequest
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ suggestion, projectId }) =>
      request<HubSuggestionView>('POST', `/hub-suggestions/${suggestion.id}/card`, {
        version: suggestion.version,
        projectId,
      }),
    onSuccess: (suggestion) => applySuggestion(client, suggestion),
    onError: (error) => layConflict(client, error),
  });
};
