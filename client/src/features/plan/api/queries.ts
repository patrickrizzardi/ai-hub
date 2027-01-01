import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BoardPlanPageView, BoardPlanView } from '@shared/validation/Board';
import type { PlanPlanningView } from '@shared/validation/PlanPlanning';

import { applyBoardPush } from '../../board/api/cache';
import { linesOf } from '../logic/lines';
import type { NodeKey, PlanTree } from '../logic/tree';
import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';

/*
 * The Plan tab's reads beyond the board itself (features/board/api, which the tab shares): the
 * picked plan's page and planning record, and its ancestors' pages for the intent carried down
 * (the org's verifier list is the Org page's, features/org/api). All are read when a plan is picked;
 * a plan's light row on the board is kept live by the board's socket, and its page is read again
 * when that row's version moves. The tab's one write is a plan's own verifier list.
 */

export const planKeys = {
  page: (id: number, version: number) => ['plan', 'page', id, version] as const,
  planning: (id: number) => ['plan', 'planning', id] as const,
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

export const useLineCounts = (tree: PlanTree): ReadonlyMap<NodeKey, number> => {
  const strategic = [...tree.nodes.values()].flatMap((node) =>
    node.kind === 'plan' && node.plan.level === 'strategic' ? [node] : [],
  );
  const pages = usePlanPages(strategic.map((node) => node.plan));
  const found = new Map<NodeKey, number>();
  strategic.forEach((node, at) => {
    const lines = linesOf(pages[at]);
    if (lines !== null) {
      found.set(node.key, lines.length);
    }
  });
  return found;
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

// The light row the board holds, cut from a page.
const rowOf = (page: BoardPlanPageView): BoardPlanView => ({
  id: page.id,
  userId: page.userId,
  projectId: page.projectId,
  title: page.title,
  intent: page.intent,
  rollup: page.rollup,
  status: page.status,
  level: page.level,
  style: page.style,
  rigor: page.rigor,
  parentPlanId: page.parentPlanId,
  lineKey: page.lineKey,
  supersedesPlanId: page.supersedesPlanId,
  approval: page.approval,
  approvalTaskId: page.approvalTaskId,
  version: page.version,
  createdAt: page.createdAt,
  updatedAt: page.updatedAt,
});

/**
 * Sets a plan's own verifier list (PATCH /plans/:id): a list replaces the org's for the plan's
 * cards, null goes back to the org's. The answer is the whole page, cached under its new version,
 * and the board's row takes that version, so the tab shows it with no refetch. A plan changed since
 * it was read answers 409.
 */
export const usePlanVerifiers = (): UseMutationResult<
  BoardPlanPageView,
  ApiError,
  { readonly page: BoardPlanPageView; readonly ids: ReadonlyArray<number> | null }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ page, ids }) =>
      request<BoardPlanPageView>('PATCH', `/plans/${page.id}`, {
        version: page.version,
        verifierAgentIds: ids,
      }),
    onSuccess: (page) => {
      client.setQueryData(planKeys.page(page.id, page.version), page);
      applyBoardPush(client, { kind: 'boardPlan', row: rowOf(page) });
    },
  });
};
