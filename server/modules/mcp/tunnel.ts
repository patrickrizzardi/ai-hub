import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import Server from '../../database/models/Server';
import { vetServerAddress } from '../hostAccess/serverAddress';
import { serverConnector } from '../hostAccess/serverConnector';
import { usableTarget } from '../hostAccess/servers';
import { ServersError } from '../hostAccess/serversErrors';
import type { TransportError } from '../hostAccess/transport';

/*
 * The fetch an MCP server that runs on one of the owner's SSH servers (McpServer.ts `ssh`) crosses.
 * Each request first makes sure the server's connection carries a forward to the service's port
 * (hostAccess/portForward.ts): a unix socket only the hub can reach, so the agent can reach the
 * service only through the proxy, never directly, and never gets a shell. The request then goes
 * through that socket, so the service sees an ordinary request for http://127.0.0.1:<port><path>
 * (the URL the hub built, never one a user typed). Resolving the forward on every request is what
 * makes the tunnel come back by itself after the link or the connection restarted, and what makes
 * an SSH switch turned off, a changed host key or a deleted server stop the next request.
 *
 * Every check the ssh tool makes runs here too (the server is the user's, the address policy, the
 * SSH switch, a key, a confirmed host key); a failure is thrown as an Error naming the server and
 * why, which the MCP client reports as the connection's or the call's failure.
 */

const FORWARD_TIMEOUT_MS = 20_000;

export interface SshTunnelTarget {
  userId: number;
  serverId: number;
  // the port the service listens on, on the server's loopback
  port: number;
}

const transportText = (error: TransportError): string => {
  if (error.kind === 'hostKeyChanged') {
    return `the server presented a different host key (${error.fingerprint}) from the one you confirmed`;
  }
  if (error.kind === 'timeout') return 'the tunnel did not come up in time';
  if (error.kind === 'cancelled') return 'the call was stopped';
  if (error.kind === 'blockedAddress') return 'the address is blocked';
  if (error.kind === 'notConfigured') return error.detail;
  if (error.kind === 'refused') return `the server refused the connection: ${error.detail}`;
  if (error.kind === 'unreachable') return `the server could not be reached: ${error.detail}`;
  return 'the server needs a login first';
};

// The socket that reaches the service, or why it cannot be had. Thrown text names the server.
const socketFor = async (
  tunnel: SshTunnelTarget,
  signal: AbortSignal | undefined,
): Promise<string> => {
  const server = await Server.findOne({ where: { id: tunnel.serverId, userId: tunnel.userId } });
  if (server === null) throw new Error('SSH tunnel: the server it runs on no longer exists');
  const reason = (why: string): Error =>
    new Error(`SSH tunnel through server "${server.name}": ${why}`);
  const vetted = await vetServerAddress(tunnel.userId, server.name, server.host);
  if (!vetted.ok) throw reason(vetted.message);
  const target = await usableTarget(tunnel.userId, tunnel.serverId).catch((error: unknown) => {
    throw error instanceof ServersError ? reason(error.message) : error;
  });
  if (target.hostKey === null) {
    throw reason('its host key is not confirmed (or it changed since it was confirmed)');
  }
  const forwarded = await serverConnector().forwardPort(
    { ...target, address: vetted.address },
    {
      remotePort: tunnel.port,
      timeoutMs: FORWARD_TIMEOUT_MS,
      signal: signal ?? new AbortController().signal,
    },
  );
  if (!forwarded.ok) throw reason(transportText(forwarded.error));
  return forwarded.value.socketPath;
};

// O(1) per request apart from the connector's: a forward that is up costs a lookup.
export const tunnelFetch =
  (tunnel: SshTunnelTarget): FetchLike =>
  async (input, init) => {
    const socketPath = await socketFor(tunnel, init?.signal ?? undefined);
    // Bun's fetch reaches a unix socket through `unix`; the URL's host is only the Host header
    return fetch(input, { ...init, unix: socketPath } as RequestInit);
  };
