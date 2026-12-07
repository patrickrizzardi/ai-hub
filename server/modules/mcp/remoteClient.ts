import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { remoteFetchOverride, useRemoteFetch } from './remoteFetch';

// tests replace the network boundary through this module as well as through remoteFetch.ts
export { useRemoteFetch };

/*
 * The hub as an MCP client of one remote (hosted) server over Streamable HTTP: connect, list the
 * server's tools, call one, close. The hub, not the agent's sandbox, holds the connection and the
 * bearer token (an API key, or an OAuth access token resolved by bearerToken.ts): it travels only as
 * the `Authorization: Bearer` header of these requests, and every failure text leaves here with it
 * removed (describeFailure), so nothing this module returns can carry it. Errors are returned as values ({ ok: false, error }), never thrown past here.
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
  // the API key, or the OAuth access token already fresh; null: the server needs no sign-in
  bearerToken: string | null;
  // what the token is, for the failure text when the server refuses it (default 'key')
  bearerKind?: 'key' | 'OAuth access token';
  // the fetch this server's requests cross, when it is not the runtime's (an SSH tunnel, tunnel.ts)
  fetch?: FetchLike;
}

export interface RemoteConnection {
  // the server's tools exactly as it listed them, input schemas included
  tools: Array<Tool>;
  instructions: string | undefined;
  // the server's result as it gave it (text, image and resource blocks included); a failure of the
  // call itself is an `isError` result naming the failure
  call: (toolName: string, args: Record<string, unknown> | undefined) => Promise<CallToolResult>;
  // the same call, saying whether the server refused it with a 401 (connectServer.ts retries those
  // on an OAuth server with a renewed token)
  callChecked: (
    toolName: string,
    args: Record<string, unknown> | undefined,
  ) => Promise<{ result: CallToolResult; unauthorized: boolean }>;
  close: () => Promise<void>;
}

// unauthorized: the server answered 401, the one failure a fresh OAuth access token may cure
export type RemoteConnect =
  { ok: true; connection: RemoteConnection } | { ok: false; error: string; unauthorized: boolean };

const messageOf = (error: unknown): string => {
  if (error instanceof Error) {
    const { code } = error as { code?: unknown };
    return typeof code === 'number' || typeof code === 'string'
      ? `${error.message} (${String(code)})`
      : error.message;
  }
  return String(error);
};

/*
 * One line saying why a call to the server failed, with every secret in `secrets` taken out (the
 * API key; an OAuth sign-in's client secret, refresh token and access token) and cut to a length a
 * notice can carry. `credential` names what a 401 refused. O(text x secrets) time.
 */
export const describeFailure = (
  error: unknown,
  secrets: ReadonlyArray<string | null>,
  credential: 'key' | 'OAuth access token' = 'key',
): string => {
  let text = messageOf(error).replaceAll(/\s+/g, ' ').trim();
  for (const secret of secrets) {
    if (secret !== null && secret !== '') text = text.replaceAll(secret, '[redacted]');
  }
  if (/unauthorized|unauthorised|\b401\b/i.test(text)) {
    text = `rejected the ${credential} (${text})`;
  }
  return text.length > MAX_FAILURE_CHARS ? `${text.slice(0, MAX_FAILURE_CHARS)}…` : text;
};

const isUnauthorized = (error: unknown): boolean =>
  error instanceof StreamableHTTPError && error.code === 401;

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

interface LiveClient {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

const isEstablished = (value: unknown): value is { live: LiveClient; tools: Array<Tool> } =>
  typeof value === 'object' && value !== null && 'live' in value && 'tools' in value;

const isSessionLost = (error: unknown): boolean =>
  error instanceof StreamableHTTPError && error.code === 404;

/*
 * Connects and lists the tools. O(tools) memory; one request per page of tools. Gives up after
 * CONNECT_TIMEOUT_MS, or when `signal` fires (a turn's cancel).
 *
 * A server that answers 404 to a call on a session it issued has lost the session (it restarted):
 * it never processed the call, so the call is made once more on a fresh initialize. No other
 * failure is retried, a timed-out call included: it may have run.
 */
export const connectRemote = async (
  target: RemoteTarget,
  signal?: AbortSignal,
): Promise<RemoteConnect> => {
  const fetchToUse = target.fetch ?? remoteFetchOverride();
  const credential = target.bearerKind ?? 'key';
  const timeout = AbortSignal.timeout(CONNECT_TIMEOUT_MS);
  const connecting = signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
  // a new client on a new session; ends it again if the connection or the listing fails
  const establish = async (): Promise<{ live: LiveClient; tools: Array<Tool> }> => {
    const transport = new StreamableHTTPClientTransport(new URL(target.url), {
      requestInit: {
        redirect: 'error',
        ...(target.bearerToken === null
          ? {}
          : { headers: { Authorization: `Bearer ${target.bearerToken}` } }),
      },
      ...(fetchToUse === undefined ? {} : { fetch: fetchToUse }),
    });
    const client = new Client(CLIENT_INFO);
    try {
      await client.connect(transport, { signal: connecting });
      return { live: { client, transport }, tools: await listAllTools(client, connecting) };
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  };
  const callOn = async (
    live: LiveClient,
    toolName: string,
    args: Record<string, unknown> | undefined,
  ): Promise<CallToolResult> =>
    (await live.client.callTool(
      { name: toolName, ...(args === undefined ? {} : { arguments: args }) },
      undefined,
      { timeout: CALL_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) },
    )) as CallToolResult;
  const established = await establish().catch((error: unknown) => error);
  if (!isEstablished(established)) {
    const reason = connecting.aborted && timeout.aborted ? 'did not answer in time' : null;
    return {
      ok: false,
      error: reason ?? describeFailure(established, [target.bearerToken], credential),
      unauthorized: reason === null && isUnauthorized(established),
    };
  }
  let { live } = established;
  const failure = (
    toolName: string,
    error: unknown,
  ): { result: CallToolResult; unauthorized: boolean } => ({
    unauthorized: isUnauthorized(error),
    result: {
      isError: true,
      content: [
        {
          type: 'text',
          text: `MCP server "${target.name}" failed on ${toolName}: ${describeFailure(error, [target.bearerToken], credential)}`,
        },
      ],
    },
  });
  // The session that replaces `lost`, made once however many calls found it lost at the same time: a
  // call that finds `live` already replaced uses the new one, so no call ends a session another is using.
  let replacing: Promise<LiveClient> | null = null;
  const replaceLost = async (lost: LiveClient): Promise<LiveClient> => {
    if (live !== lost) return live;
    replacing ??= establish()
      .then((reconnected) => {
        ({ live } = reconnected);
        return live;
      })
      .finally(() => {
        replacing = null;
      });
    const fresh = await replacing;
    await lost.client.close().catch(() => undefined);
    return fresh;
  };
  const callChecked: RemoteConnection['callChecked'] = async (toolName, args) => {
    const used = live;
    try {
      return { result: await callOn(used, toolName, args), unauthorized: false };
    } catch (error) {
      if (!isSessionLost(error) || used.transport.sessionId === undefined) {
        return failure(toolName, error);
      }
      try {
        return {
          result: await callOn(await replaceLost(used), toolName, args),
          unauthorized: false,
        };
      } catch (retryError) {
        return failure(toolName, retryError);
      }
    }
  };
  return {
    ok: true,
    connection: {
      tools: established.tools,
      instructions: established.live.client.getInstructions(),
      callChecked,
      call: async (toolName, args) => (await callChecked(toolName, args)).result,
      close: async () => {
        await live.client.close().catch(() => undefined);
      },
    },
  };
};
