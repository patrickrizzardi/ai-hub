import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import * as v from 'valibot';
import { CALL_TIMEOUT_MS } from '../remoteClient';
import { listedToolName } from '../proxyServer';
import { targetOf } from './entry';
import type { DatabaseRef } from './entry';
import { DEFAULT_LIMITS } from './limits';
import { runDatabaseQuery } from './query';

export const DATABASE_TOOL_NAME = 'query';

const QUERY_MAX_CHARS = 20_000;
const QueryArgumentsSchema = v.strictObject({
  query: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(QUERY_MAX_CHARS)),
});

const limitsText = `Read only. A call is stopped at ${DEFAULT_LIMITS.deadlineMs / 1000} seconds. An answer holds at most ${DEFAULT_LIMITS.maxRows} rows (Redis: ${DEFAULT_LIMITS.maxRows * 2} elements) and ${DEFAULT_LIMITS.maxBytes / 1024} KB, and says truncated when it was cut.`;

export const databaseToolDescription = (
  ref: Pick<DatabaseRef, 'kind'>,
  entryName: string,
): string =>
  ref.kind === 'redis'
    ? `Runs one read command on the Redis "${entryName}", such as GET key, TTL key or SCAN 0 MATCH user:*. ${limitsText}`
    : `Runs one read-only SQL statement on the ${ref.kind === 'postgres' ? 'Postgres' : 'MySQL'} database "${entryName}". ${limitsText} Use LIMIT.`;

const inputSchema = (ref: Pick<DatabaseRef, 'kind'>): Record<string, unknown> => ({
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: ref.kind === 'redis' ? 'One Redis read command' : 'One SQL statement',
      maxLength: QUERY_MAX_CHARS,
    },
  },
  required: ['query'],
  additionalProperties: false,
});

const toolResult = (
  text: string,
  isError: boolean,
): { content: Array<{ type: 'text'; text: string }>; isError?: true } => ({
  content: [{ type: 'text' as const, text }],
  ...(isError ? { isError: true } : {}),
});

export interface DatabaseEntryRef {
  id: number;
  userId: number;
  name: string;
  database: DatabaseRef;
}

export const databaseToolName = (entryName: string): string =>
  listedToolName(entryName, DATABASE_TOOL_NAME);

export const databaseMcpServer = (entry: DatabaseEntryRef): McpSdkServerConfigWithInstance => {
  const instance = new McpServer(
    { name: entry.name, version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: DATABASE_TOOL_NAME,
        description: databaseToolDescription(entry.database, entry.name),
        inputSchema: inputSchema(entry.database) as { type: 'object' },
      },
    ],
  }));
  instance.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== DATABASE_TOOL_NAME) {
      return toolResult(`This server has one tool, ${DATABASE_TOOL_NAME}`, true);
    }
    const parsed = v.safeParse(QueryArgumentsSchema, request.params.arguments);
    if (!parsed.success) {
      return toolResult(
        `query takes one text field, query, 1 to ${QUERY_MAX_CHARS} characters`,
        true,
      );
    }
    const opened = await targetOf(entry, entry.database);
    if (!opened.ok) return toolResult(opened.error, true);
    const outcome = await runDatabaseQuery(opened.target, parsed.output.query);
    return outcome.ok ? toolResult(outcome.text, false) : toolResult(outcome.error, true);
  });
  return { type: 'sdk', name: entry.name, instance, timeout: CALL_TIMEOUT_MS };
};
