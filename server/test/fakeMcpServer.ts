import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

/*
 * A remote MCP server for tests: Streamable HTTP, stateless, answering only requests that carry
 * `Authorization: Bearer <token>`. It stands where a hosted server (Meshy) would, behind the
 * network boundary the hub's client crosses: tests point the hub's fetch at it (fetchTo).
 *
 * Its tools are written as raw JSON Schema on purpose, with what a zod round trip would lose
 * ($defs and $ref, oneOf, additionalProperties false, a format): a test comparing what the model
 * is shown with what the server listed needs a schema that cannot survive a lossy conversion.
 */

export const FAKE_MCP_HOST = 'mcp.test.invalid';
export const FAKE_MCP_URL = `https://${FAKE_MCP_HOST}/mcp`;

export const REMOTE_TOOLS: Array<Tool> = [
  {
    name: 'make_model',
    description: 'Makes a model from a prompt',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1 },
        style: { oneOf: [{ const: 'realistic' }, { const: 'cartoon' }] },
        size: { $ref: '#/$defs/size' },
        callback: { type: 'string', format: 'uri' },
      },
      required: ['prompt'],
      additionalProperties: false,
      $defs: { size: { type: 'integer', minimum: 1, maximum: 4096 } },
    },
  },
  {
    name: 'broken',
    description: 'Always fails',
    inputSchema: { type: 'object', properties: {} },
  },
];

// A one pixel PNG
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export const MAKE_MODEL_RESULT: CallToolResult = {
  content: [
    { type: 'text', text: 'task 42 started' },
    { type: 'image', data: PIXEL, mimeType: 'image/png' },
    {
      type: 'resource',
      resource: { uri: 'meshy://task/42', mimeType: 'application/json', text: '{"id":42}' },
    },
  ],
  structuredContent: { id: 42 },
};

export interface FakeMcpCall {
  authorization: string | null;
  tool: string;
  args: unknown;
}

export interface FakeMcpServer {
  port: number;
  // every request's Authorization header, answered or refused
  authorizations: Array<string | null>;
  calls: Array<FakeMcpCall>;
  // from now on only this token is accepted (an OAuth access token that was renewed or revoked)
  acceptOnly: (token: string) => void;
  // while on, a tools/call is answered 401 even with the accepted token (a token that dies after
  // the connection was made and is refused again once renewed); counted in refusedToolCalls
  refuseToolCalls: (on: boolean) => void;
  refusedToolCalls: () => number;
  // a fetch that sends a request for FAKE_MCP_URL to this server, anything else to the network
  fetchTo: FetchLike;
  stop: () => Promise<void>;
}

const callResult = (tool: string, args: unknown): CallToolResult => {
  if (tool === 'make_model') return MAKE_MODEL_RESULT;
  return {
    isError: true,
    content: [{ type: 'text', text: `no such luck: ${JSON.stringify(args)}` }],
  };
};

export const startFakeMcpServer = (token: string): FakeMcpServer => {
  const authorizations: Array<string | null> = [];
  const calls: Array<FakeMcpCall> = [];
  let accepted = token;
  let refusingToolCalls = false;
  let refusedToolCalls = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request): Promise<Response> => {
      const authorization = request.headers.get('authorization');
      authorizations.push(authorization);
      if (authorization !== `Bearer ${accepted}`) return new Response(null, { status: 401 });
      if (refusingToolCalls) {
        const sent: unknown = await request
          .clone()
          .json()
          .catch(() => null);
        if (
          typeof sent === 'object' &&
          sent !== null &&
          'method' in sent &&
          sent.method === 'tools/call'
        ) {
          refusedToolCalls += 1;
          return new Response(null, { status: 401 });
        }
      }
      const mcp = new McpServer(
        { name: 'fake-remote', version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: REMOTE_TOOLS }));
      mcp.server.setRequestHandler(CallToolRequestSchema, (call) => {
        calls.push({
          authorization,
          tool: call.params.name,
          args: call.params.arguments,
        });
        return callResult(call.params.name, call.params.arguments);
      });
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await mcp.connect(transport);
      return transport.handleRequest(request);
    },
  });
  const port = server.port ?? 0;
  const fetchTo: FetchLike = async (input, init) => {
    const wanted = new URL(String(input));
    if (wanted.host !== FAKE_MCP_HOST) return fetch(input, init);
    return fetch(`http://127.0.0.1:${port}${wanted.pathname}${wanted.search}`, init);
  };
  return {
    port,
    authorizations,
    calls,
    acceptOnly: (next) => {
      accepted = next;
    },
    refuseToolCalls: (on) => {
      refusingToolCalls = on;
    },
    refusedToolCalls: () => refusedToolCalls,
    fetchTo,
    stop: async () => {
      await server.stop(true);
    },
  };
};
