import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  OrgGroupAssignAnswer as OrgGroupAssignWire,
  OrgGroupDeleteAnswer as OrgGroupDeleteWire,
  OrgGroupProjectsAnswer as OrgGroupProjectsWire,
  OrgSeatDeleteAnswer as OrgSeatDeleteWire,
  OrgVerifiersView,
} from '@shared/validation/Org';

import { applyBulkSaved, libraryKeys } from '@/features/library/api/cache';
import type { Request } from '@/features/library/api/http';
import { ApiError, useRequest } from '@/features/library/api/http';
import type { Wire } from '@/features/library/api/types';

import {
  dropLine,
  dropGroup,
  dropOwnerLine,
  dropSeat,
  orgKeys,
  swapGroup,
  swapLine,
  swapOwnerLine,
  swapSeat,
  swapSeats,
} from './cache';
import type {
  GroupAssignment,
  LinePatch,
  NewGroup,
  NewLine,
  NewOwnerLine,
  NewSeat,
  OrgChart,
  OrgGroup,
  OrgLine,
  OrgOwnerLine,
  OrgSeat,
  SeatPatch,
} from './types';

// The agents in these answers are rows as JSON sends them: times as text.
type OrgGroupAssignAnswer = Wire<OrgGroupAssignWire>;
type OrgGroupDeleteAnswer = Wire<OrgGroupDeleteWire>;
type OrgSeatDeleteAnswer = Wire<OrgSeatDeleteWire>;
type OrgGroupProjectsAnswer = Wire<OrgGroupProjectsWire>;

/*
 * Every org chart read and write (server/transport/http/org.ts). A write answers with the full row
 * and the row is swapped into the cached chart; GET /org reloads it on load and after a reconnect.
 * A line the chart's rules refuse answers 409 with the reason, which reaches the caller as the
 * ApiError's message.
 */

export const useOrg = (): UseQueryResult<OrgChart, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: orgKeys.chart,
    queryFn: async () => request('GET', '/org'),
    refetchOnReconnect: true,
  });
};

/**
 * Reloads the chart over GET: after a write of several rows that only partly went through, so the
 * cached chart matches the server again rather than holding half the change.
 */
export const useReloadOrg = (): (() => Promise<void>) => {
  const client = useQueryClient();
  return async () => client.refetchQueries({ queryKey: orgKeys.chart });
};

export const useCreateSeat = (): UseMutationResult<OrgSeat, ApiError, NewSeat> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<OrgSeat>('POST', '/org/seats', body),
    onSuccess: (seat) => swapSeat(client, seat),
  });
};

export const usePatchSeat = (): UseMutationResult<
  OrgSeat,
  ApiError,
  { id: number; body: SeatPatch }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) => request<OrgSeat>('PATCH', `/org/seats/${id}`, body),
    onSuccess: (seat) => swapSeat(client, seat),
  });
};

/**
 * A seat's delete takes its lines with it, and every agent's line context follows the lines. A 404
 * most likely means the seat is already gone (another tab deleted it), which is what the caller
 * asked for, so it counts as removed; but the status alone cannot tell that from a 404 for another
 * reason, so the chart is read again rather than the seat dropped from the cache. A deleted seat's
 * answer carries the agent row of its agent when it lost the projects of its group: swapped into
 * the library.
 */
export const useDeleteSeat = (): UseMutationResult<
  { outcome: 'deleted'; answer: OrgSeatDeleteAnswer } | { outcome: 'gone' },
  ApiError,
  number
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => {
      try {
        const answer = await request<OrgSeatDeleteAnswer>('DELETE', `/org/seats/${id}`);
        return { outcome: 'deleted' as const, answer };
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          return { outcome: 'gone' as const };
        }
        throw error;
      }
    },
    onSuccess: async (result, id) => {
      if (result.outcome === 'gone') {
        await client.refetchQueries({ queryKey: orgKeys.chart });
      } else {
        dropSeat(client, id);
        await applyBulkSaved(client, result.answer.agents);
      }
      await client.invalidateQueries({ queryKey: libraryKeys.agentDetails });
    },
  });
};

// The hub's text about an agent's lines (an agent's contextBreakdown.lineContext) is worked out by
// the server from the chart, so a line write marks every open agent detail stale to be re-read.
const refreshLineContext = async (client: ReturnType<typeof useQueryClient>): Promise<void> =>
  client.invalidateQueries({ queryKey: libraryKeys.agentDetails });

export const useCreateLine = (): UseMutationResult<OrgLine, ApiError, NewLine> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<OrgLine>('POST', '/org/lines', body),
    onSuccess: async (line) => {
      swapLine(client, line);
      await refreshLineContext(client);
    },
  });
};

export const usePatchLine = (): UseMutationResult<
  OrgLine,
  ApiError,
  { id: number; body: LinePatch }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) => request<OrgLine>('PATCH', `/org/lines/${id}`, body),
    onSuccess: async (line) => {
      swapLine(client, line);
      await refreshLineContext(client);
    },
  });
};

/**
 * A line from the owner changes what the seat's agent is told (its line context gains the "who you
 * report to" block), so, like any line write, it marks the open agent details stale.
 */
export const useCreateOwnerLine = (): UseMutationResult<OrgOwnerLine, ApiError, NewOwnerLine> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<OrgOwnerLine>('POST', '/org/owner-lines', body),
    onSuccess: async (line) => {
      swapOwnerLine(client, line);
      await refreshLineContext(client);
    },
  });
};

export const useDeleteOwnerLine = (): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/org/owner-lines/${id}`),
    onSuccess: async (_nothing, id) => {
      dropOwnerLine(client, id);
      await refreshLineContext(client);
    },
  });
};

export const useDeleteLine = (): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/org/lines/${id}`),
    onSuccess: async (_nothing, id) => {
      dropLine(client, id);
      await refreshLineContext(client);
    },
  });
};

/*
 * Groups are cosmetic: a name and a box round some seats. REST group writes push no websocket
 * message, so each answer is swapped into the cached chart here. A 409 (duplicate name) or 400
 * reaches the caller as the ApiError's message.
 */

export const useCreateGroup = (): UseMutationResult<OrgGroup, ApiError, NewGroup> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<OrgGroup>('POST', '/org/groups', body),
    onSuccess: (group) => swapGroup(client, group),
  });
};

export const useRenameGroup = (): UseMutationResult<
  OrgGroup,
  ApiError,
  { id: number; body: NewGroup }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) => request<OrgGroup>('PATCH', `/org/groups/${id}`, body),
    onSuccess: (group) => swapGroup(client, group),
  });
};

/** Deletes a group; the answer is the agents that lost a project with it, swapped into the library. */
export const useDeleteGroup = (): UseMutationResult<OrgGroupDeleteAnswer, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<OrgGroupDeleteAnswer>('DELETE', `/org/groups/${id}`),
    onSuccess: async ({ agents }, id) => {
      dropGroup(client, id);
      await applyBulkSaved(client, agents);
    },
  });
};

/**
 * Puts seats in a group, or in none with groupId null; the answer is the updated seat rows and the
 * agents whose projects changed with the move, swapped into the library.
 */
export const useAssignGroup = (): UseMutationResult<
  OrgGroupAssignAnswer,
  ApiError,
  GroupAssignment
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<OrgGroupAssignAnswer>('POST', '/org/groups/assign', body),
    onSuccess: async ({ seats, agents }) => {
      swapSeats(client, seats);
      await applyBulkSaved(client, agents);
    },
  });
};

/** Projects to link to, and to unlink from, these groups in one write (PUT /org/groups/projects). */
export interface GroupProjectsChange {
  readonly groupIds: ReadonlyArray<number>;
  readonly add: ReadonlyArray<number>;
  readonly remove: ReadonlyArray<number>;
}

/**
 * Sends one group-projects write and swaps its answer into the caches: the groups into the chart,
 * the agents whose projects changed into the library. It takes the query client and request rather
 * than being a hook, so the new-project dialog's link (which outlives the dialog) can run it too.
 */
export const putGroupProjects = async (
  client: QueryClient,
  request: Request,
  { groupIds, add, remove }: GroupProjectsChange,
): Promise<OrgGroupProjectsAnswer> => {
  const answer = await request<OrgGroupProjectsAnswer>('PUT', '/org/groups/projects', {
    groupIds: [...groupIds],
    changes: { projects: { add: [...add], remove: [...remove] } },
  });
  for (const group of answer.groups) {
    swapGroup(client, group);
  }
  await applyBulkSaved(client, answer.agents);
  return answer;
};

/** Links projects to groups, or unlinks them: every agent in a group gets, or loses, the project. */
export const useSetGroupProjects = (): UseMutationResult<
  OrgGroupProjectsAnswer,
  ApiError,
  GroupProjectsChange
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (change) => putGroupProjects(client, request, change),
  });
};

/** The org's allowed verifier agents (GET /org/verifiers): the list a plan with none of its own uses. */
export const useOrgVerifiers = (): UseQueryResult<OrgVerifiersView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: orgKeys.verifiers,
    queryFn: async () => request('GET', '/org/verifiers'),
    refetchOnReconnect: true,
  });
};

/**
 * Replaces the org's whole verifier list (PUT /org/verifiers); the answer is the stored setting and
 * goes straight into the cache. An id that is not one of the owner's agents answers 404.
 */
export const usePutOrgVerifiers = (): UseMutationResult<
  OrgVerifiersView,
  ApiError,
  ReadonlyArray<number>
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (ids) =>
      request<OrgVerifiersView>('PUT', '/org/verifiers', { verifierAgentIds: ids }),
    onSuccess: (view) => {
      client.setQueryData(orgKeys.verifiers, view);
    },
  });
};
