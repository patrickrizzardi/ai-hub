import type { UseQueryResult } from '@tanstack/react-query';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { BoardPlanPageView } from '@shared/validation/Board';
import type { OrgVerifiersView } from '@shared/validation/Org';
import type { PlanPlanningView } from '@shared/validation/PlanPlanning';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';

/*
 * The Plan tab's reads beyond the board itself (features/board/api, which the tab shares): the
 * picked plan's page and planning record, its ancestors' pages for the intent carried down, and the
 * org's verifier list. All are read when a plan is picked; a plan's light row on the board is kept
 * live by the board's socket, and its page is read again when that row's version moves.
 */

export const planKeys = {
  page: (id: number, version: number) => ['plan', 'page', id, version] as const,
  planning: (id: number) => ['plan', 'planning', id] as const,
  verifiers: ['org', 'verifiers'] as const,
};

/** A plan's page (GET /plans/:id), keyed by the version its board row holds. */
export const usePlanPage = (
  plan: { readonly id: number; readonly version: number } | null,
): UseQueryResult<BoardPlanPageView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: planKeys.page(plan?.id ?? 0, plan?.version ?? 0),
    queryFn: async () => request('GET', `/plans/${plan?.id}`),
    enabled: plan !== null,
    placeholderData: (previous: BoardPlanPageView | undefined) =>
      previous?.id === plan?.id ? previous : undefined,
  });
};

/** The pages of several plans: the picked plan's ancestors, nearest first. */
export const usePlanPages = (
  plans: ReadonlyArray<{ readonly id: number; readonly version: number }>,
): Array<BoardPlanPageView | undefined> => {
  const request = useRequest();
  return useQueries({
    queries: plans.map((plan) => ({
      queryKey: planKeys.page(plan.id, plan.version),
      queryFn: async (): Promise<BoardPlanPageView> => request('GET', `/plans/${plan.id}`),
    })),
  }).map((result) => result.data);
};

/** What the plan's guided planning recorded: its leader and its R5 answer. */
export const usePlanPlanning = (
  planId: number | null,
): UseQueryResult<PlanPlanningView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: planKeys.planning(planId ?? 0),
    queryFn: async () => request('GET', `/plans/${planId}/planning`),
    enabled: planId !== null,
  });
};

/** The org's allowed verifier agents, the list a plan with no list of its own uses. */
export const useOrgVerifiers = (): UseQueryResult<OrgVerifiersView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: planKeys.verifiers,
    queryFn: async () => request('GET', '/org/verifiers'),
  });
};
