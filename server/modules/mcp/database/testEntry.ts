import type McpServer from '../../../database/models/McpServer';
import type { McpTestResult } from '../../../../shared/validation/McpServer';
import { databaseMcpServer, DATABASE_TOOL_NAME, databaseToolDescription } from './databaseServer';
import { databaseRefOf, targetOf } from './entry';
import { DEFAULT_LIMITS } from './limits';
import { runDatabaseQuery } from './query';

const TEST_DEADLINE_MS = 20_000;
const TEST_READ = { postgres: 'SELECT 1', mysql: 'SELECT 1', redis: 'PING' } as const;

export type SchemaTokenCounterOf = (
  server: ReturnType<typeof databaseMcpServer>,
  userId: number,
) => Promise<number>;

export const testDatabaseEntry = async (
  server: McpServer,
  countSchemaTokens: SchemaTokenCounterOf,
): Promise<McpTestResult> => {
  const ref = databaseRefOf(server);
  if (ref === null) throw new Error('testDatabaseEntry was given a server that is not a database');
  const opened = await targetOf(server, ref);
  if (!opened.ok) return { ok: false, tools: [], error: opened.error };
  const outcome = await runDatabaseQuery(opened.target, TEST_READ[ref.kind], {
    ...DEFAULT_LIMITS,
    deadlineMs: TEST_DEADLINE_MS,
  });
  if (!outcome.ok) return { ok: false, tools: [], error: outcome.error };
  const entry = { id: server.id, userId: server.userId, name: server.name, database: ref };
  let schemaTokens: number | null = null;
  try {
    schemaTokens = await countSchemaTokens(databaseMcpServer(entry), server.userId);
  } catch (error) {
    console.error(`Counting the tool schemas of MCP server ${server.id} failed`, error);
  }
  return {
    ok: true,
    tools: [{ name: DATABASE_TOOL_NAME, description: databaseToolDescription(ref, server.name) }],
    ...(schemaTokens === null ? {} : { schemaTokens }),
  };
};
