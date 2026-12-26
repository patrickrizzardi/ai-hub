import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { escapePromptText } from '../notes/promptText';
import { connectServer } from './connectServer';
import type { RemoteConnection } from './remoteClient';
import { listedToolName, proxyServer } from './proxyServer';
import { remoteToolLine } from './toolIndexLine';
import {
  databaseMcpServer,
  databaseToolDescription,
  databaseToolName,
} from './database/databaseServer';
import type { DatabaseRef } from './database/entry';

/*
 * The remote MCP servers one turn of a work session runs with (migration 129, McpServer.ts). Each
 * attached server is connected from the hub, on the owner's key or a fresh OAuth access token (bearerToken.ts) and nowhere else, and
 * offered to the run as an in-process server of its own name (proxyServer.ts), so the model sees
 * `mcp__<name>__<tool>` tools and the key never enters the agent's sandbox, environment or
 * arguments. A server that cannot be connected does not stop the turn: it is reported in `failures`
 * as one line naming it and why, which the turn puts in the agent's prompt, so its tools are never
 * dropped without the agent being told. Nothing here throws: failures are values.
 */

// What a turn needs of one attached server; the key or OAuth sign-in stays in the secrets store
// until the connection.
export interface RemoteMcpRef {
  id: number;
  userId: number;
  name: string;
  url: string;
  secretId: number | null;
  oauthSecretId: number | null;
  // where it runs on one of the owner's SSH servers (tunnel.ts); both null for a hosted server
  sshServerId: number | null;
  sshPort: number | null;
  database: DatabaseRef | null;
}

export interface TurnMcpServers {
  // the servers that connected, as the run's in-process servers by name
  servers: Record<string, McpSdkServerConfigWithInstance>;
  // every tool of those servers as the CLI names it (what the run's tool list must hold)
  toolNames: Array<string>;
  toolLines: Array<string>;
  // one line per server that failed, naming it and why
  failures: Array<string>;
  // ends every connection; safe to call twice
  close: () => Promise<void>;
}

// The reason can carry text the remote server chose, and the line sits in a block of the hub's own
// system prompt, so the reason is escaped: a tag in it cannot close the block or open another.
const failureLine = (name: string, why: string): string =>
  `MCP server "${name}" is attached to you but could not be reached, so you have none of its tools this turn: ${escapePromptText(why)}`;

/*
 * Connects every server at once, so the turn waits for the slowest rather than their sum
 * (CONNECT_TIMEOUT_MS each at worst). O(servers x tools) time and memory.
 */
export const connectTurnServers = async (
  refs: Array<RemoteMcpRef>,
  signal: AbortSignal,
): Promise<TurnMcpServers> => {
  const connected: Array<{ ref: RemoteMcpRef; connection: RemoteConnection }> = [];
  const failures: Array<string> = [];
  const databases = refs.flatMap((ref) =>
    ref.database === null ? [] : [{ ...ref, database: ref.database }],
  );
  const attempts = await Promise.all(
    refs
      .filter((ref) => ref.database === null)
      .map(async (ref) => {
        const outcome = await connectServer(ref, signal).catch((error: unknown) => {
          console.error(`Signing in to MCP server ${ref.id} failed`, error);
          return {
            ok: false as const,
            error: 'its sign-in could not be read',
            unauthorized: false,
          };
        });
        return { ref, outcome };
      }),
  );
  for (const { ref, outcome } of attempts) {
    if (outcome.ok) connected.push({ ref, connection: outcome.connection });
    else failures.push(failureLine(ref.name, outcome.error));
  }
  return {
    servers: {
      ...Object.fromEntries(
        connected.map(({ ref, connection }) => [ref.name, proxyServer(ref.name, connection)]),
      ),
      ...Object.fromEntries(databases.map((ref) => [ref.name, databaseMcpServer(ref)])),
    },
    toolNames: [
      ...connected.flatMap(({ ref, connection }) =>
        connection.tools.map((tool) => listedToolName(ref.name, tool.name)),
      ),
      ...databases.map((ref) => databaseToolName(ref.name)),
    ],
    toolLines: [
      ...connected.flatMap(({ ref, connection }) =>
        connection.tools.map((tool) =>
          remoteToolLine(listedToolName(ref.name, tool.name), tool.description),
        ),
      ),
      ...databases.map((ref) =>
        remoteToolLine(databaseToolName(ref.name), databaseToolDescription(ref.database, ref.name)),
      ),
    ],
    failures,
    close: async () => {
      await Promise.all(connected.map(async ({ connection }) => connection.close()));
    },
  };
};
