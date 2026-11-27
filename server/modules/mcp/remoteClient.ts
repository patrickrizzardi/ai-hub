import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

/*
 * The hub as an MCP client of one remote (hosted) server over Streamable HTTP: connect, list the
 * server's tools, call one, close. The hub, not the agent's sandbox, holds the connection and the
 * key: the key travels only as the `Authorization: Bearer` header of these requests, and every
 * failure text leaves here with the key removed (describeFailure), so nothing this module returns
 * can carry it. Errors are returned as values ({ ok: false, error }), never thrown past here.
 *
 * The key never leaves the server's own origin: requests the hub makes (initialize, tool calls)
 * refuse a redirect outright (`redirect: 'error'`), and the SDK's optional GET stream follows a
 * redirect only within the same origin and refuses a cross-origin one.
 *
 * Tests give their own fetch (useRemoteFetch), the network boundary the real calls cross.
 */

export const CONNECT_TIMEOUT_MS = 15_000;
// A hosted tool may start real work (rendering, generation), so a call gets minutes, not the
// SDK client's default minute.
export const CALL_TIMEOUT_MS = 300_000;
const MAX_TOOL_PAGES = 20;
const MAX_FAILURE_CHARS = 200;
const CLIENT_INFO = { name: 'ai-hub', version: '1.0.0' };

export interface RemoteTarget {
  // the hub's name for the server, which a failed call's text names
  name: string;
  url: string;
  // null: the server needs no key
  apiKey: string | null;
}

export interface RemoteConnection {
  // the server's tools exactly as it listed them, input schemas included
  tools: Array<Tool>;
  instructions: string | undefined;
  // the server's result as it gave it (text, image and resource blocks included); a failure of the
  // call itself is an `isError` result naming the failure
  call: (toolName: string, args: Record<string, unknown> | undefined) => Promise<CallToolResult>;
  close: () => Promise<void>;
}

export type RemoteConnect =
  { ok: true; connection: RemoteConnection } | { ok: false; error: string };

let remoteFetch: FetchLike | undefined = undefined;

// Replaces the fetch every remote connection uses; no argument restores the runtime's.
export const useRemoteFetch = (replacement?: FetchLike): void => {
  remoteFetch = replacement;
};

const messageOf = (error: unknown): string => {
  if (error instanceof Error) {
    const { code } = error as { code?: unknown };
    return typeof code === 'number' || typeof code === 'string'
      ? `${error.message} (${String(code)})`
      : error.message;
  }
  return String(error);
};

// One line saying why a call to the server failed, with the key taken out and cut to a length a
// notice can carry.
export const describeFailure = (error: unknown, apiKey: string | null): string => {
  let text = messageOf(error).replaceAll(/\s+/g, ' ').trim();
  if (apiKey !== null && apiKey !== '') text = text.replaceAll(apiKey, '[key]');
  if (/unauthorized|unauthorised|\b401\b/i.test(text)) text = `rejected the key (${text})`;
  return text.length > MAX_FAILURE_CHARS ? `${text.slice(0, MAX_FAILURE_CHARS)}…` : text;
};

const listAllTools = async (client: Client, signal: AbortSignal): Promise<Array<Tool>> => {
  const tools: Array<Tool> = [];
  let cursor: string | undefined = undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
    const listed = await client.listTools(cursor === undefined ? {} : { cursor }, { signal });
    tools.push(...listed.tools);
    cursor = listed.nextCursor;
    if (cursor === undefined) return tools;
  }
  throw new Error(`the server lists more than ${MAX_TOOL_PAGES} pages of tools`);
};

/*
 * Connects and lists the tools. O(tools) memory; one request per page of tools. Gives up after
 * CONNECT_TIMEOUT_MS, or when `signal` fires (a turn's cancel).
 */
export const connectRemote = async (
  target: RemoteTarget,
  signal?: AbortSignal,
): Promise<RemoteConnect> => {
  const transport = new StreamableHTTPClientTransport(new URL(target.url), {
    requestInit: {
      redirect: 'error',
      ...(target.apiKey === null ? {} : { headers: { Authorization: `Bearer ${target.apiKey}` } }),
    },
    ...(remoteFetch === undefined ? {} : { fetch: remoteFetch }),
  });
  const client = new Client(CLIENT_INFO);
  const timeout = AbortSignal.timeout(CONNECT_TIMEOUT_MS);
  const connecting = signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
  try {
    await client.connect(transport, { signal: connecting });
    const tools = await listAllTools(client, connecting);
    return {
      ok: true,
      connection: {
        tools,
        instructions: client.getInstructions(),
        call: async (toolName, args) => {
          try {
            const result = await client.callTool(
              { name: toolName, ...(args === undefined ? {} : { arguments: args }) },
              undefined,
              { timeout: CALL_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) },
            );
            return result as CallToolResult;
          } catch (error) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `MCP server "${target.name}" failed on ${toolName}: ${describeFailure(error, target.apiKey)}`,
                },
              ],
            };
          }
        },
        close: async () => {
          await client.close().catch(() => undefined);
        },
      },
    };
  } catch (error) {
    await client.close().catch(() => undefined);
    const reason = connecting.aborted && timeout.aborted ? 'did not answer in time' : null;
    return { ok: false, error: reason ?? describeFailure(error, target.apiKey) };
  }
};
