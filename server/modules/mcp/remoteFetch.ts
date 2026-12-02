import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

/*
 * The fetch every request the hub makes toward a remote MCP server uses, its connections
 * (remoteClient.ts) and its OAuth token renewals (oauthRefresh.ts) alike: the one network boundary
 * the module crosses. Tests give their own (useRemoteFetch); no argument restores the runtime's.
 */
let replacement: FetchLike | undefined = undefined;

export const useRemoteFetch = (next?: FetchLike): void => {
  replacement = next;
};

// The replacement a test gave, or undefined to use the runtime's fetch.
export const remoteFetchOverride = (): FetchLike | undefined => replacement;
