import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import type { GitApprovals } from '@shared/validation/Project';
import type { WorktreeView } from '@shared/validation/Worktree';

import { orgKeys } from '../../org/api/cache';

import {
  applyBulkSaved,
  dropAgent,
  dropItem,
  libraryKeys,
  refreshItemUsage,
  removeRow,
  swapAgent,
  swapProject,
  swapRole,
  swapRule,
  swapRunbook,
} from './cache';

import type { ApiError } from './http';
import { useRequest } from './http';
import type {
  Agent,
  AgentDetailView,
  AgentPrompt,
  BulkItemRolesBody,
  BulkItemRolesReview,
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

/**
 * The text behind each item of an agent's prompt budget, read only once `enabled` (the first item
 * opened, or the whole prompt asked for): it is large, so the agent's own read leaves it out. Its
 * cache key sits under the agent's (`libraryKeys.agentPrompt`), so whatever re-reads the agent
 * re-reads this.
 */
export const useAgentPrompt = (
  id: number,
  enabled: boolean,
): UseQueryResult<AgentPrompt, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.agentPrompt(id),
    queryFn: async () => request('GET', `/agents/${id}/prompt`),
    enabled,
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

/**
 * The agents attached to one project: the agents list, narrowed to those whose `projectIds` hold
 * it. It reads the list rather than GET /projects/:id/agents on purpose: every agent save, bulk
 * attach and "row updated" push swaps the agent's row into the list (`swapAgent`), so an agent
 * attached anywhere shows here at once, where a read of its own would keep its first answer.
 */
export const useProjectAgents = (projectId: number): UseQueryResult<Array<Agent>, ApiError> => {
  const request = useRequest();
  const select = useCallback(
    (agents: Array<Agent>) => agents.filter((agent) => agent.projectIds.includes(projectId)),
    [projectId],
  );
  return useQuery({
    queryKey: libraryKeys.agents,
    queryFn: async (): Promise<Array<Agent>> => request('GET', '/agents'),
    select,
  });
};

/**
 * How many rules and runbooks belong to a project, read fresh from the server each time it is
 * asked (GET /rules?projectId= and /runbooks?projectId=), for the confirm before the project and
 * they are deleted. Nothing is read while `projectId` is null. Undefined until both answer.
 */
export const useProjectItemCounts = (
  projectId: number | null,
): { readonly rules: number; readonly runbooks: number } | undefined => {
  const request = useRequest();
  const rules = useQuery({
    queryKey: libraryKeys.projectItems('rules', projectId ?? 0),
    queryFn: async (): Promise<Array<Rule>> => request('GET', `/rules?projectId=${projectId}`),
    enabled: projectId !== null,
    staleTime: 0,
  });
  const runbooks = useQuery({
    queryKey: libraryKeys.projectItems('runbooks', projectId ?? 0),
    queryFn: async (): Promise<Array<Runbook>> =>
      request('GET', `/runbooks?projectId=${projectId}`),
    enabled: projectId !== null,
    staleTime: 0,
  });
  return rules.data === undefined || runbooks.data === undefined
    ? undefined
    : { rules: rules.data.length, runbooks: runbooks.data.length };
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

/**
 * The review of a roles-only bulk edit of rules or runbooks, re-asked as the staged roles change.
 * Writes nothing; null while nothing is staged. As `useBulkPreview`, `data` is only ever the answer
 * for the body passed now.
 */
export const useBulkItemRolesPreview = (
  kind: ItemKind,
  body: BulkItemRolesBody | null,
): UseQueryResult<BulkItemRolesReview, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.bulkItemRolesPreview(kind, body),
    queryFn: async () => request('POST', `/${itemPath[kind]}/bulk/preview`, body),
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

/** Creates an agent; the row joins the list, and its roles change who gets each rule and runbook. */
export const useCreateAgent = (): UseMutationResult<Agent, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<Agent>('POST', '/agents', body),
    onSuccess: async (agent) => {
      await swapAgent(client, agent);
      await refreshItemUsage(client);
    },
  });
};

/**
 * Deletes an agent (the delete answers with no body): its row leaves the list and every count, and
 * the org's verifier list, which the server took it off, is read again.
 * `onDeleted` runs first, before any cache is touched, and whether or not the caller is still on
 * screen: the page must move off the agent before its detail is dropped, or the open editor
 * re-reads a row that is gone and replaces itself (and the callbacks of `mutate` with it).
 */
export const useDeleteAgent = (
  onDeleted: () => void,
): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/agents/${id}`),
    onSuccess: async (_nothing, id) => {
      onDeleted();
      await dropAgent(client, id);
      await client.invalidateQueries({ queryKey: orgKeys.verifiers });
    },
  });
};

/**
 * Deletes a rule or a runbook. Every agent that had it loses it, so their rows, details and the
 * item lists are re-read (the delete answers with no body to swap in). `onDeleted` runs first, as
 * for an agent.
 */
export const useDeleteItem = (
  kind: ItemKind,
  onDeleted: () => void,
): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/${itemPath[kind]}/${id}`),
    onSuccess: async (_nothing, id) => {
      onDeleted();
      await dropItem(client, kind, id);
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
    onSuccess: async ({ agents }) => applyBulkSaved(client, agents),
  });
};

/**
 * Saves staged roles on several rules or runbooks, all or none. The answer carries every changed
 * row whole, swapped into the list; the agents that gain or lose an item (their prompts, groups
 * and who-gets-it lists) are re-read.
 */
/** What a roles-only bulk save answers with: the saved rows, whole, under their kind's name. */
export type BulkItemRolesSaved = { rules: Array<Rule> } | { runbooks: Array<Runbook> };

export const useBulkItemRolesSave = (
  kind: ItemKind,
): UseMutationResult<BulkItemRolesSaved, ApiError, BulkItemRolesBody> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body): Promise<BulkItemRolesSaved> => {
      const path = `/${itemPath[kind]}/bulk`;
      if (kind === 'rule') {
        const { rules } = await request<{ rules?: Array<Rule> }>('PUT', path, body);
        if (rules === undefined) {
          throw new Error('The save answered without the saved rules');
        }
        return { rules };
      }
      const { runbooks } = await request<{ runbooks?: Array<Runbook> }>('PUT', path, body);
      if (runbooks === undefined) {
        throw new Error('The save answered without the saved runbooks');
      }
      return { runbooks };
    },
    onSuccess: async (saved) => {
      if ('rules' in saved) {
        for (const row of saved.rules) {
          swapRule(client, row);
        }
      } else {
        for (const row of saved.runbooks) {
          swapRunbook(client, row);
        }
      }
      await Promise.all(
        [libraryKeys.agents, libraryKeys.agentDetails, libraryKeys.itemAgentsAll].map(
          async (queryKey) => client.invalidateQueries({ queryKey }),
        ),
      );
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

/**
 * Deletes a project and its workspace (the delete answers with no body). Every agent it was
 * attached to loses it, so the agents are re-read; its own rules and runbooks go with it on the
 * server, which pushes nothing for them, so both lists are re-read too. `onDeleted` runs first, as
 * for an agent, so the page moves off the project before its row leaves the list.
 */
export const useDeleteProject = (
  onDeleted: (id: number) => void,
): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/projects/${id}`),
    onSuccess: async (_nothing, id) => {
      onDeleted(id);
      client.setQueryData<Array<Project>>(libraryKeys.projects, (list) => removeRow(list, id));
      await Promise.all(
        [
          libraryKeys.agents,
          libraryKeys.agentDetails,
          libraryKeys.rules,
          libraryKeys.runbooks,
          libraryKeys.itemAgentsAll,
        ].map(async (queryKey) => client.invalidateQueries({ queryKey })),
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
 * Gives a project with no GitHub repository one (PUT /projects/:id/github); the hub answers the full
 * row, swapped into the projects list with no refetch. A refusal (a 409) carries the hub's reason.
 */
export const useAttachProjectGithub = (): UseMutationResult<
  Project,
  ApiError,
  { readonly projectId: number; readonly githubUrl: string }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ projectId, githubUrl }) => {
      // the hub answers the stored row, its owner included; the client's rows leave it out
      const { userId: _owner, ...project } = await request<Project & { userId?: number }>(
        'PUT',
        `/projects/${projectId}/github`,
        { githubUrl },
      );
      return project;
    },
    onSuccess: (project) => {
      swapProject(client, project);
    },
  });
};

/**
 * Sets some of a project's git approval switches (PUT /projects/:id/git-approvals), the rest kept
 * by the hub; the answered row replaces the project everywhere.
 */
export const useSaveGitApprovals = (): UseMutationResult<
  Project,
  ApiError,
  { readonly projectId: number; readonly patch: Partial<GitApprovals> }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ projectId, patch }) => {
      // the hub answers the stored row, its owner included; the client's rows leave it out
      const { userId: _owner, ...project } = await request<Project & { userId?: number }>(
        'PUT',
        `/projects/${projectId}/git-approvals`,
        patch,
      );
      return project;
    },
    onSuccess: (project) => {
      swapProject(client, project);
    },
  });
};

/**
 * Every worktree the hub kept because it holds unsaved work, across projects; a "row updated"
 * push for one moves it in or out (`swapWorktree`).
 */
export const useKeptWorktrees = (): UseQueryResult<Array<WorktreeView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: libraryKeys.keptWorktrees,
    queryFn: async () => request('GET', '/worktrees?status=needsAttention'),
  });
};

/** Renames a role; its new name shows wherever the role does (agent groups, chips, usage lists). */
export const useRenameRole = (): UseMutationResult<
  Role,
  ApiError,
  { id: number; name: string }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, name }) => request<Role>('PUT', `/roles/${id}`, { name }),
    onSuccess: async (role) => {
      swapRole(client, role);
      await Promise.all(
        [libraryKeys.agentDetails, libraryKeys.itemAgentsAll].map(async (queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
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
