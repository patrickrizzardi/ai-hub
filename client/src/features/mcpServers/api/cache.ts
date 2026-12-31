import type { QueryClient } from '@tanstack/react-query';

import { upsertRow } from '@/lib/upsertRow';
import { libraryKeys, removeRow } from '../../library/api/cache';
import type { Agent, AgentDetailView } from '../../library/api/types';
import type { McpServerView } from '@shared/validation/McpServer';

/** Every key the MCP servers screens cache under; one place, so a swap and a fetch never disagree. */
export const mcpKeys = {
  all: ['mcpServers'] as const,
  /** The owner's servers (GET /mcp-servers). */
  list: ['mcpServers', 'list'] as const,
  /** One server's Connect status (GET /mcp-servers/:id/oauth). */
  oauthStatus: (id: number) => ['mcpServers', 'oauth', id] as const,
  /** The callback address to register with a provider (GET /mcp-oauth/redirect-uri). */
  redirectUri: ['mcpServers', 'redirectUri'] as const,
};

/**
 * A server as a write answered or the hub pushed it, put into the list in place of the row with
 * its id, or at the end when it is new. A list not loaded yet stays unloaded: its first read holds
 * the server. The view carries no timestamp, so the row that lands last wins.
 */
export const swapMcpServer = (client: QueryClient, server: McpServerView): void => {
  client.setQueryData<Array<McpServerView>>(mcpKeys.list, (list) => upsertRow(list, server));
};

const withoutServer = <Row extends { readonly mcpServerIds: ReadonlyArray<number> }>(
  agent: Row,
  id: number,
): Row =>
  agent.mcpServerIds.includes(id)
    ? { ...agent, mcpServerIds: agent.mcpServerIds.filter((serverId) => serverId !== id) }
    : agent;

/**
 * A server the owner deleted. The hub pushes neither the delete nor the agents it was attached to,
 * so the server leaves the list and every cached agent (the agents list and each opened agent's
 * detail) here, with no refetch. An agent's prompt text sits under the same key prefix as its
 * detail and is left alone (its key is longer).
 */
export const dropMcpServer = (client: QueryClient, id: number): void => {
  client.setQueryData<Array<McpServerView>>(mcpKeys.list, (list) => removeRow(list, id));
  client.setQueryData<Array<Agent>>(libraryKeys.agents, (list) =>
    list?.map((agent) => withoutServer(agent, id)),
  );
  client.setQueriesData<AgentDetailView>(
    { queryKey: libraryKeys.agentDetails, predicate: (query) => query.queryKey.length === 3 },
    (detail) => (detail === undefined ? detail : withoutServer(detail, id)),
  );
};
