import { useMemo } from 'react';

import { inBackground } from '@/lib/background';

import { useAgentPrompt } from '../api/queries';
import type { AgentDetailView, PromptItem } from '../api/types';

/** One line of an agent's prompt budget: what it is called, what it weighs, what kind it is. */
export type BudgetItem = AgentDetailView['contextBreakdown']['items'][number];

/** The CLI writes these two itself: the hub counts them and holds no text for them. */
export const isCliOwned = (item: BudgetItem): boolean =>
  item.kind === 'cli' || item.kind === 'environment';

export const isDeferred = (item: BudgetItem): boolean => item.deferred === true;

export const upFrontParts = (
  items: ReadonlyArray<BudgetItem>,
): ReadonlyArray<{ readonly label: string; readonly tokens: number | null }> =>
  items
    .filter((item) => !isDeferred(item))
    .map((item) => ({ label: item.label, tokens: item.tokens }));

/** Which item a text belongs to: the breakdown and the text list name their items alike. */
export const itemKey = (item: { readonly kind: string; readonly label: string }): string =>
  `${item.kind}:${item.label}`;

export interface PromptTexts {
  /**
   * `idle`: not asked for yet. `ready`: every item of the budget has its text. A text read for
   * an older breakdown is `loading` until the read for this one lands.
   */
  readonly status: 'idle' | 'loading' | 'error' | 'ready';
  /** Why the read failed, written to be shown. */
  readonly failure: string;
  readonly retry: () => void;
  /** The text behind `item`, once ready. */
  readonly of: (item: BudgetItem) => PromptItem | undefined;
}

/**
 * The text behind the agent's prompt budget, read once `asked`. It is matched to the budget's items
 * by kind and label, never by position, so a text read for an older breakdown is never shown beside
 * a newer one.
 */
export const usePromptTexts = (agent: AgentDetailView, asked: boolean): PromptTexts => {
  const query = useAgentPrompt(agent.id, asked);
  const byKey = useMemo(
    () => new Map((query.data?.items ?? []).map((item) => [itemKey(item), item])),
    [query.data],
  );
  const complete = agent.contextBreakdown.items.every((item) => byKey.has(itemKey(item)));
  const retrying = query.isError && query.isFetching;
  const status = ((): PromptTexts['status'] => {
    if (query.isError && !retrying) {
      return 'error';
    }
    if (query.data !== undefined && complete && !retrying) {
      return 'ready';
    }
    return asked ? 'loading' : 'idle';
  })();
  return {
    status,
    failure: query.error?.message ?? '',
    retry: () => inBackground(query.refetch()),
    of: (item) => byKey.get(itemKey(item)),
  };
};
