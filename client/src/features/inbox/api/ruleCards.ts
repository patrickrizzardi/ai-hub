import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  UnimportableCheck,
  UnimportableDismissResult,
  UnimportableFieldsInput,
  UnimportableFixResult,
  UnimportableRuleCard,
  UnimportableRuleCards,
} from '@shared/validation/RuleSync';

import { inBackground } from '@/lib/background';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { inboxKeys } from './cache';
import { applyPushedTask } from './waitingCache';

/*
 * The Inbox's unimportable-rule cards (card #519): a rules-sync card the owner can fix on the card.
 * Paths and answers follow shared/validation/RuleSync.ts (server/transport/http/ruleSync.ts).
 */

/** What the owner did to a rule card, kept so its answer stays on screen after the card leaves the list. */
export type RuleCardOutcome =
  | {
      readonly kind: 'fixed';
      readonly card: UnimportableRuleCard;
      readonly result: UnimportableFixResult;
      readonly at: string;
    }
  | { readonly kind: 'dismissed'; readonly card: UnimportableRuleCard; readonly at: string };

/**
 * The open unimportable-rule cards. A card is told apart from the rest of the waiting cards by its
 * task id being in this list. The list is read again whenever the set of waiting cards changes (a
 * new card arrives, one is answered), with the last answer held meanwhile. Nothing is asked while no
 * card waits.
 */
export const useRuleCards = (
  waitingIds: ReadonlyArray<number>,
): UseQueryResult<UnimportableRuleCards, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.ruleCards(waitingIds.join(',')),
    queryFn: async () => request<UnimportableRuleCards>('GET', '/rule-sync/unimportable'),
    enabled: waitingIds.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
};

/**
 * What would be wrong with the file if `fields` were applied, as Fix and import would judge it; it
 * writes nothing. `null` asks nothing. Each set of fields is its own query, so an answer for text
 * the owner has typed past never shows for the text in the field.
 */
export const useRuleFieldsCheck = (
  taskId: number,
  fields: UnimportableFieldsInput | null,
): UseQueryResult<UnimportableCheck, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: inboxKeys.ruleCheck(taskId, JSON.stringify(fields)),
    queryFn: async () =>
      request<UnimportableCheck>('POST', `/rule-sync/unimportable/${taskId}/check`, fields),
    enabled: fields !== null,
    staleTime: 30_000,
    retry: false,
  });
};

/** What the owner did to the card this session, or null. The cache holds it; nothing is fetched. */
export const useRuleCardOutcome = (taskId: number): RuleCardOutcome | null => {
  const { data } = useQuery({
    queryKey: inboxKeys.ruleOutcome(taskId),
    queryFn: async () => Promise.resolve<RuleCardOutcome | null>(null),
    initialData: null,
    staleTime: Infinity,
    enabled: false,
  });
  return data;
};

const keepOutcome = (client: QueryClient, taskId: number, outcome: RuleCardOutcome): void => {
  client.setQueryData<RuleCardOutcome | null>(inboxKeys.ruleOutcome(taskId), outcome);
};

export interface RuleFix {
  readonly card: UnimportableRuleCard;
  /** The corrected fields: each is the whole new value; one left out stays as the file has it. */
  readonly fields: UnimportableFieldsInput;
}

/**
 * Fixes the file and imports the rule. The answer (the closed card, the imported rule, where the
 * file change went) is kept as the card's outcome, since the card may be gone from the list and 404
 * on its next read once the fixed file lands. A refusal reads the cards again, so the problems
 * shown are the hub's now; the error carries the reason (`code` in its body).
 */
export const useFixRuleCard = (): UseMutationResult<UnimportableFixResult, ApiError, RuleFix> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ card, fields }) =>
      request<UnimportableFixResult>('POST', `/rule-sync/unimportable/${card.taskId}/fix`, fields),
    onSuccess: (result, { card }) => {
      keepOutcome(client, card.taskId, {
        kind: 'fixed',
        card,
        result,
        at: new Date().toISOString(),
      });
      applyPushedTask(client, result.task);
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.ruleCardsAll }));
    },
    onError: () => {
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.ruleCardsAll }));
    },
  });
};

/** Closes the card with nothing imported; the hub asks again only if the file changes. */
export const useDismissRuleCard = (): UseMutationResult<
  UnimportableDismissResult,
  ApiError,
  UnimportableRuleCard
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (card) =>
      request<UnimportableDismissResult>('POST', `/rule-sync/unimportable/${card.taskId}/dismiss`),
    onSuccess: ({ task }, card) => {
      keepOutcome(client, card.taskId, { kind: 'dismissed', card, at: new Date().toISOString() });
      applyPushedTask(client, task);
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.ruleCardsAll }));
    },
    onError: () => {
      inBackground(client.invalidateQueries({ queryKey: inboxKeys.ruleCardsAll }));
    },
  });
};
