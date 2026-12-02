import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  McpOAuthDiscovered,
  McpOAuthRedirectUri,
  McpOAuthStart,
  McpOAuthStarted,
  McpOAuthStatus,
  McpServerCreate,
  McpServerPatch,
  McpServerView,
  McpTestResult,
} from '@shared/validation/McpServer';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { dropMcpServer, mcpKeys, swapMcpServer } from './cache';

/*
 * Every MCP server read and write. Paths follow shared/validation/McpServer.ts. Each write answers
 * the whole view, swapped into the cache with no refetch; a Test and a change of the agents a
 * server is attached to arrive as pushed rows (useMcpServersSocket). The API key goes out in one
 * body and never comes back: every answer is a view with only `hasKey`.
 */

export const useMcpServers = (): UseQueryResult<Array<McpServerView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: mcpKeys.list,
    queryFn: async () => request('GET', '/mcp-servers'),
  });
};

/**
 * `gcTime: 0` on the two writes that carry the key, so a finished mutation, whose variables hold
 * the key text, leaves memory when the dialog that made it unmounts (as the secrets do).
 */
export const useCreateMcpServer = (): UseMutationResult<
  McpServerView,
  ApiError,
  McpServerCreate
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<McpServerView>('POST', '/mcp-servers', body),
    onSuccess: (server) => swapMcpServer(client, server),
    gcTime: 0,
  });
};

/** Changes a server's fields; a new url or key clears its last Test (the hub does that). */
export const useUpdateMcpServer = (): UseMutationResult<
  McpServerView,
  ApiError,
  { readonly id: number; readonly body: McpServerPatch }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) => request<McpServerView>('PATCH', `/mcp-servers/${id}`, body),
    onSuccess: (server) => swapMcpServer(client, server),
    gcTime: 0,
  });
};

export const useDeleteMcpServer = (): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/mcp-servers/${id}`),
    onSuccess: (_none, id) => dropMcpServer(client, id),
  });
};

/**
 * Connects to the server with its stored key and lists its tools. A server that cannot be reached
 * or refuses the key is an answer with `ok` false, not an error. The answer is not the row, so the
 * list is read again for the stored result the hub kept (its push lands the same row sooner).
 */
export const useTestMcpServer = (): UseMutationResult<McpTestResult, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<McpTestResult>('POST', `/mcp-servers/${id}/test`),
    onSuccess: async () => client.invalidateQueries({ queryKey: mcpKeys.list }),
  });
};

/** What the hub finds of a server's sign-in at an address; works before the server is saved. */
export const useDiscoverOauth = (): UseMutationResult<McpOAuthDiscovered, ApiError, string> => {
  const request = useRequest();
  return useMutation({
    mutationFn: async (url) => request<McpOAuthDiscovered>('POST', '/mcp-oauth/discover', { url }),
  });
};

/** The callback address the owner registers in the provider's OAuth app. */
export const useRedirectUri = (): UseQueryResult<McpOAuthRedirectUri, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: mcpKeys.redirectUri,
    queryFn: async () => request('GET', '/mcp-oauth/redirect-uri'),
    staleTime: Infinity,
  });
};

/** Whether a server is signed in, and when its unfinished Connect expires (null: none is open). */
export const useOauthStatus = (id: number | null): UseQueryResult<McpOAuthStatus, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: mcpKeys.oauthStatus(id ?? 0),
    queryFn: async () => request('GET', `/mcp-servers/${id}/oauth`),
    enabled: id !== null,
    // the answer is only as fresh as the moment it is read: a Connect may have opened since
    staleTime: 0,
  });
};

/** Starts a Connect and answers the provider's page. The client secret goes out here and nowhere else. */
export const useStartOauth = (): UseMutationResult<
  McpOAuthStarted,
  ApiError,
  { readonly id: number; readonly body: McpOAuthStart }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) =>
      request<McpOAuthStarted>('POST', `/mcp-servers/${id}/oauth/start`, body),
    onSuccess: async (_started, { id }) =>
      client.invalidateQueries({ queryKey: mcpKeys.oauthStatus(id) }),
    gcTime: 0,
  });
};

/** Removes the client secret the hub holds for a server's sign-in; the answer is the whole row. */
export const useRemoveClientSecret = (): UseMutationResult<McpServerView, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) =>
      request<McpServerView>('DELETE', `/mcp-servers/${id}/oauth/client-secret`),
    onSuccess: (server) => swapMcpServer(client, server),
  });
};
