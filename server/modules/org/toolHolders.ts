import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { claudeTools, isHubTool } from '../../../shared/validation/Claude';
import type { HubToolName } from '../../../shared/validation/Claude';
import type { HolderQuery } from '../../../shared/validation/Holders';
import { grantedHubToolsFor } from './reach';

const HUB_PREFIX = 'mcp__hub__';

export type HoldersOfResult =
  { ok: true; agentIds: Array<number> } | { ok: false; refusal: string };

const cliNameOf = (name: string): string | null => {
  const trimmed = name.trim();
  const hubName = trimmed.startsWith(HUB_PREFIX) ? trimmed : `${HUB_PREFIX}${trimmed}`;
  if (isHubTool(hubName)) return hubName;
  return (claudeTools as ReadonlyArray<string>).includes(trimmed) ? trimmed : null;
};

interface HoldRow {
  agentId: string;
  tools: Array<string>;
  mcpNames: Array<string> | null;
}

interface Holds {
  builtInTools: ReadonlySet<string>;
  hubTools: ReadonlySet<string>;
  mcpServers: Array<string>;
}

const holdsOf = async (userId: number, agentIds: Array<number>): Promise<Map<number, Holds>> => {
  const [rows, granted] = await Promise.all([
    sequelize.query<HoldRow>(
      `SELECT "a"."id" AS "agentId", "a"."tools",
         array_agg("m"."name" ORDER BY "m"."name") FILTER (WHERE "m"."id" IS NOT NULL) AS "mcpNames"
       FROM "agents" AS "a"
       LEFT JOIN "agentMcpServers" AS "l" ON "l"."agentId" = "a"."id" AND "l"."userId" = "a"."userId"
       LEFT JOIN "mcpServers" AS "m" ON "m"."id" = "l"."mcpServerId" AND "m"."userId" = "a"."userId"
       WHERE "a"."id" IN (:agentIds) AND "a"."userId" = :userId
       GROUP BY "a"."id", "a"."tools"`,
      { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
    ),
    grantedHubToolsFor(userId, agentIds, null),
  ]);
  const rowOf = new Map(rows.map((row) => [Number(row.agentId), row]));
  return new Map(
    agentIds.map((agentId) => [
      agentId,
      {
        builtInTools: new Set((rowOf.get(agentId)?.tools ?? []).filter((name) => !isHubTool(name))),
        hubTools: new Set<string>(granted.get(agentId) ?? ([] as Array<HubToolName>)),
        mcpServers: rowOf.get(agentId)?.mcpNames ?? [],
      },
    ]),
  );
};

const sshToolFor: Record<'observe' | 'admin', string> = {
  observe: 'mcp__hub__ssh_probe',
  admin: 'mcp__hub__ssh',
};

const holds = (held: Holds, query: HolderQuery, cliName: string | null): boolean => {
  if (query.kind === 'tool') {
    return held.builtInTools.has(cliName ?? '') || held.hubTools.has(cliName ?? '');
  }
  if (query.kind === 'mcpServer') {
    const wanted = query.name.trim().toLowerCase();
    return held.mcpServers.some((name) => name.toLowerCase() === wanted);
  }
  return held.hubTools.has(sshToolFor[query.level]);
};

export const holdersOf = async (
  userId: number,
  agentIds: Array<number>,
  query: HolderQuery,
): Promise<HoldersOfResult> => {
  const cliName = query.kind === 'tool' ? cliNameOf(query.name) : null;
  if (query.kind === 'tool' && cliName === null) {
    return {
      ok: false,
      refusal: `No tool named "${query.name}": give the name of a hub tool (such as git_merge) or of the SDK's (such as Bash). A tool of a remote MCP server is found by mcpServer.`,
    };
  }
  if (agentIds.length === 0) return { ok: true, agentIds: [] };
  const heldBy = await holdsOf(userId, agentIds);
  return {
    ok: true,
    agentIds: agentIds.filter((agentId) => {
      const held = heldBy.get(agentId);
      return held !== undefined && holds(held, query, cliName);
    }),
  };
};
