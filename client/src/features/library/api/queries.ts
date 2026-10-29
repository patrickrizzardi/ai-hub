import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  libraryKeys,
  refreshItemUsage,
  removeRow,
  swapAgent,
  swapRole,
  swapRule,
  swapRunbook,
} from './cache';
import type { ApiError } from './http';
import { useRequest } from './http';
import type {
  Agent,
  AgentDetailView,
  BulkPreview,
  BulkRequest,
  DeleteImpact,
  ItemAgent,
  ItemKind,
  JoinPreview,
  Project,
  Role,
  Rule,
  Runbook,
  Tools,
} from './types';

/*
 * Every Library read and write. Paths follow server/transport/http and the contract comments in
 * shared/validation; a save answers with the full row and the row is swapped into the cache.
 */

const itemPath = { rule: 'rules', runbook: 'runbooks' } as const;

export const useAgents = (): UseQueryResult<Array<Agent>, ApiError> => {
  const request = useRequest();
  return useQuery({ queryKey: libraryKeys.agents, queryFn: async () => request('GET', '/agents') });
};

export const useAgent = (id: number | null): UseQueryResult<AgentDetailView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.agent(id ?? 0),
    queryFn: async () => request('GET', `/agents/${id}`),
    enabled: id !== null,
  });
};

export const useRules = (): UseQueryResult<Array<Rule>, ApiError> => {
  const request = useRequest();
  return useQuery({ queryKey: libraryKeys.rules, queryFn: async () => request('GET', '/rules') });
};

export const useRunbooks = (): UseQueryResult<Array<Runbook>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.runbooks,
    queryFn: async () => request('GET', '/runbooks'),
  });
};

/** The agents that get one rule or runbook, each with how (by hand, or through which role). */
export const useItemAgents = (
  kind: ItemKind,
  id: number,
): UseQueryResult<Array<ItemAgent>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.itemAgents(kind, id),
    queryFn: async () => request('GET', `/${itemPath[kind]}/${id}/agents`),
  });
};

export const useRoles = (): UseQueryResult<Array<Role>, ApiError> => {
  const request = useRequest();
  return useQuery({ queryKey: libraryKeys.roles, queryFn: async () => request('GET', '/roles') });
};

export const useTools = (): UseQueryResult<Tools, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.tools,
    queryFn: async () => request('GET', '/tools'),
    staleTime: Number.POSITIVE_INFINITY,
  });
};

export const useProjects = (): UseQueryResult<Array<Project>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.projects,
    queryFn: async () => request('GET', '/projects'),
  });
};

/** What adding `roleId` to an item would do; `itemId` null for an item not saved yet. */
export const useJoinPreview = (
  roleId: number | null,
  kind: ItemKind,
  itemId: number | null,
): UseQueryResult<JoinPreview, ApiError> => {
  const request = useRequest();
  const query = new URLSearchParams({ itemKind: kind });
  if (itemId !== null) {
    query.set('itemId', String(itemId));
  }
  return useQuery({
    queryKey: libraryKeys.joinPreview(roleId ?? 0, kind, itemId),
    queryFn: async () => request('GET', `/roles/${roleId}/join-preview?${query.toString()}`),
    enabled: roleId !== null,
  });
};

export const useDeleteImpact = (roleId: number | null): UseQueryResult<DeleteImpact, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.deleteImpact(roleId ?? 0),
    queryFn: async () => request('GET', `/roles/${roleId}/delete-impact`),
    enabled: roleId !== null,
    staleTime: 0,
  });
};

/**
 * The review of a bulk edit, re-asked as the staged changes change. Writes nothing; null while
 * nothing is staged. `data` is only ever the answer for the body passed now: while the next body's
 * answer loads it is undefined, so nothing that reads it can act on a review of older staging.
 */
export const useBulkPreview = (body: BulkRequest | null): UseQueryResult<BulkPreview, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.bulkPreview(body),
    queryFn: async () => request('POST', '/agents/bulk/preview', body),
    enabled: body !== null,
  });
};

export interface AgentSave {
  readonly id: number;
  readonly body: unknown;
}

export const useSaveAgent = (): UseMutationResult<Agent, ApiError, AgentSave> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) => request<Agent>('PUT', `/agents/${id}`, body),
    onSuccess: async (agent) => {
      await swapAgent(client, agent);
      await refreshItemUsage(client);
    },
  });
};

export const useBulkSave = (): UseMutationResult<
  { agents: Array<Agent> },
  ApiError,
  BulkRequest
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<{ agents: Array<Agent> }>('PUT', '/agents/bulk', body),
    onSuccess: async ({ agents }) => {
      await Promise.all(agents.map(async (agent) => swapAgent(client, agent)));
      await refreshItemUsage(client);
    },
  });
};

export interface ItemSave {
  /** null creates the item. */
  readonly id: number | null;
  readonly body: unknown;
}

export const useSaveItem = <Item extends Rule | Runbook>(
  kind: ItemKind,
): UseMutationResult<Item, ApiError, ItemSave> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) =>
      id === null
        ? request<Item>('POST', `/${itemPath[kind]}`, body)
        : request<Item>('PUT', `/${itemPath[kind]}/${id}`, body),
    onSuccess: async (item) => {
      if (kind === 'rule') {
        swapRule(client, item as Rule);
      } else {
        swapRunbook(client, item);
      }
      // every agent's groups and figures follow the item's roles and counts, and who gets the item
      await Promise.all(
        [libraryKeys.agentDetails, libraryKeys.itemAgentsAll].map(async (queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
};

export const useCreateRole = (): UseMutationResult<Role, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (name) => request<Role>('POST', '/roles', { name }),
    onSuccess: (role) => swapRole(client, role),
  });
};

/**
 * Deletes a role. The role leaves every agent, rule and runbook, so their cached rows are re-read
 * (the delete answers with no body to swap in).
 */
export const useDeleteRole = (): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/roles/${id}`),
    onSuccess: async (_nothing, id) => {
      client.setQueryData<Array<Role>>(libraryKeys.roles, (list) => removeRow(list, id));
      await Promise.all(
        [libraryKeys.agents, libraryKeys.agentDetails].map(async (queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
      await refreshItemUsage(client);
    },
  });
};
