import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

/*
 * An MCP server standing where Unreal's does: Streamable HTTP, stateful (it issues a session id and
 * answers 404 to a session it does not know, as after a restart), no authentication, answering as an SSE
 * stream, on a port of the machine's loopback. A test reaches it through a real sshd's port forward
 * (hostAccess/portForward.ts). `restart` drops every session, as the editor restarting would.
 * `capture` answers an image as Unreal does: text holding JSON with {mimeType, data}.
 */

// A one pixel PNG
export const PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export const LOOPBACK_TOOLS: Array<Tool> = [
  {
    name: 'place_actor',
    description: 'Places an actor in the scene',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'capture',
    description: 'Captures the viewport',
    inputSchema: { type: 'object', properties: {} },
  },
];

export interface LoopbackMcp {
  port: number;
  // every tools/call received, in order
  calls: Array<{ tool: string; args: unknown }>;
  // the Host header of every request, which the service sees through the tunnel
  hosts: Array<string | null>;
  // forget every session: the next request on an old one is answered 404
  restart: () => void;
  // how many sessions it has issued, restarts included
  sessionsStarted: () => number;
  stop: () => Promise<void>;
}

export const startLoopbackMcp = (): LoopbackMcp => {
  const calls: LoopbackMcp['calls'] = [];
  const hosts: LoopbackMcp['hosts'] = [];
  let sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  let sessionsStarted = 0;
  const result = (tool: string, args: unknown): CallToolResult => {
    if (tool === 'capture') {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              returnValue: { image: { mimeType: 'image/png', data: PIXEL_PNG }, width: 1 },
            }),
          },
        ],
      };
    }
    return { content: [{ type: 'text', text: `placed ${JSON.stringify(args)}` }] };
  };
  const newSession = async (): Promise<WebStandardStreamableHTTPServerTransport> => {
    const mcp = new McpServer(
      { name: 'loopback', version: '1.0.0' },
      { capabilities: { tools: {} } },
    );
    mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: LOOPBACK_TOOLS }));
    mcp.server.setRequestHandler(CallToolRequestSchema, (call) => {
      calls.push({ tool: call.params.name, args: call.params.arguments });
      return result(call.params.name, call.params.arguments);
    });
    const transport: WebStandardStreamableHTTPServerTransport =
      new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        // cspell:ignore onsessioninitialized (the SDK option's name)
        onsessioninitialized: (id) => {
          sessions.set(id, transport);
          sessionsStarted += 1;
        },
      });
    await mcp.connect(transport);
    return transport;
  };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request): Promise<Response> => {
      hosts.push(request.headers.get('host'));
      const id = request.headers.get('mcp-session-id');
      if (id === null) return (await newSession()).handleRequest(request);
      const known = sessions.get(id);
      if (known === undefined) return new Response('session not found', { status: 404 });
      return known.handleRequest(request);
    },
  });
  return {
    port: server.port ?? 0,
    calls,
    hosts,
    restart: () => {
      sessions = new Map();
    },
    sessionsStarted: () => sessionsStarted,
    stop: async () => {
      await server.stop(true);
    },
  };
};
