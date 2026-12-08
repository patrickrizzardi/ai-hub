import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { liftImages } from './imageBlocks';
import { CALL_TIMEOUT_MS } from './remoteClient';
import type { RemoteConnection } from './remoteClient';

/*
 * A remote MCP server offered to an agent's run as an in-process SDK server of its own name, so the
 * model sees `mcp__<name>__<tool>` tools (the same way the hub's own tools ride as the server
 * `hub`, claude/tools/index.ts). The server is built on the SDK's low-level request handlers, not
 * createSdkMcpServer, because that one takes zod shapes only: it would convert each tool's schema to zod
 * and back to JSON Schema, which loses what zod cannot express ($ref, oneOf, additionalProperties,
 * formats). Here tools/list answers the remote's tools as it listed them, input schema untouched,
 * and tools/call forwards the call over the hub's connection and answers the result as the remote
 * gave it. The agent's CLI reaches it over its own stdio; nothing here is reachable from the sandbox.
 *
 * A result whose JSON text holds an image gets it as an image block (imageBlocks.ts).
 *
 * alwaysLoad: the run's tool list is a plain list with no tool-search tool, so a tool the CLI
 * deferred behind tool search could never be reached (the hub's own tools carry it for the same reason).
 */

const ALWAYS_LOAD = 'anthropic/alwaysLoad';

// How the CLI names a tool of an MCP server: characters outside [A-Za-z0-9_-] become `_`.
export const listedToolName = (serverName: string, toolName: string): string =>
  `mcp__${serverName}__${toolName.replaceAll(/[^A-Za-z0-9_-]/g, '_')}`;

// O(tools) time and memory per tools/list.
export const proxyServer = (
  serverName: string,
  connection: RemoteConnection,
): McpSdkServerConfigWithInstance => {
  const instance = new McpServer(
    { name: serverName, version: '1.0.0' },
    {
      capabilities: { tools: {} },
      ...(connection.instructions === undefined ? {} : { instructions: connection.instructions }),
    },
  );
  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: connection.tools.map((tool) => ({
      ...tool,
      _meta: { ...tool._meta, [ALWAYS_LOAD]: true },
    })),
  }));
  instance.server.setRequestHandler(CallToolRequestSchema, async (request) =>
    liftImages(await connection.call(request.params.name, request.params.arguments)),
  );
  return { type: 'sdk', name: serverName, instance, timeout: CALL_TIMEOUT_MS };
};
