import McpServer from '../../../database/models/McpServer';
import type { AgentView } from '../../../../shared/validation/Agent';

export interface RemoteMcpCost {
  name: string;
  toolNames: Array<string>;
  schemaTokens: number | null;
}

export const remoteMcpOf = async (
  userId: number,
  agents: Array<Pick<AgentView, 'id' | 'mcpServerIds'>>,
): Promise<Map<number, Array<RemoteMcpCost>>> => {
  const ids = [...new Set(agents.flatMap(({ mcpServerIds }) => mcpServerIds))];
  const servers = ids.length === 0 ? [] : await McpServer.findAll({ where: { userId, id: ids } });
  const costOf = new Map(
    servers.map(({ id, name, testResult }): [number, RemoteMcpCost] => [
      id,
      {
        name,
        toolNames: testResult?.tools.map((tool) => tool.name) ?? [],
        schemaTokens: testResult?.ok === true ? (testResult.schemaTokens ?? null) : null,
      },
    ]),
  );
  return new Map(
    agents.map(({ id, mcpServerIds }) => [
      id,
      mcpServerIds.flatMap((serverId) => {
        const cost = costOf.get(serverId);
        return cost === undefined ? [] : [cost];
      }),
    ]),
  );
};
