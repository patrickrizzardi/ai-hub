import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { guardedFetch } from './guardedFetch';

/*
 * The fetch every request the hub makes toward a remote MCP server uses, its connections
 * (remoteClient.ts) and its OAuth requests (oauthExchange.ts, oauthRefresh.ts) alike: the one
 * network boundary the module crosses. The runtime's fetch is wrapped by guardedFetch.ts, which
 * refuses the hub host's own loopback and link-local addresses. Tests give their own
 * (useRemoteFetch), which stands in for the whole network; no argument restores the runtime's.
 */
let replacement: FetchLike | undefined = undefined;

export const useRemoteFetch = (next?: FetchLike): void => {
  replacement = next;
};

const guardedRuntimeFetch = guardedFetch(async (input, init) => fetch(input, init));

export const remoteFetch = (): FetchLike => replacement ?? guardedRuntimeFetch;
