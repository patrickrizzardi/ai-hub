import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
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
