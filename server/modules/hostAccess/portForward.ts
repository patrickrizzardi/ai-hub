import { join } from 'node:path';

/*
 * One local forward on a server's ControlMaster: a unix socket in the connection's hub-only folder
 * (workFolder.ts) that ssh connects to <remoteHost>:<remotePort> from the server for every client of
 * the socket. The host is the server's own loopback unless the caller names another machine behind
 * it (a database on the server's private network, mcp/database); only the hub's stored entries ever
 * name one, never an agent. A unix socket, not a loopback TCP port, on purpose: a TCP port is reachable from any
 * sandbox on the hub host, a socket in the hub-only folder only from the hub, so no agent can
 * reach the forwarded service except through the hub (an MCP server of the owner's, mcp/tunnel.ts).
 *
 * The forward is asked of the master by a mux client (`ssh -O forward`, `-O cancel`): the master's
 * own ClearAllForwardings only clears forwards from its own options, a mux request is not one.
 * The forward ends with the master, which removes the folder and so the socket.
 */

// the longest a unix socket path may be on Linux (sun_path is 108 bytes with the terminating NUL)
const MAX_SOCKET_PATH_CHARS = 107;
export const LOOPBACK_HOST = '127.0.0.1';
const FORWARD_HOST_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

export interface ForwardSpec {
  // 1-65535, the port the service listens on, on the server's loopback or on `remoteHost`
  remotePort: number;
  remoteHost?: string;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface ForwardedSocket {
  socketPath: string;
}

const isForwardablePort = (port: number): boolean =>
  Number.isInteger(port) && port >= 1 && port <= 65_535;

export const isForwardableHost = (host: string): boolean => FORWARD_HOST_PATTERN.test(host);

export const forwardKey = (remotePort: number, remoteHost: string = LOOPBACK_HOST): string =>
  `${remoteHost}:${remotePort}`;

// The socket's path in the connection folder, or null when it would be too long for a unix socket.
export const forwardSocketPath = (
  folder: string,
  remotePort: number,
  remoteHost: string = LOOPBACK_HOST,
): string | null => {
  const path =
    remoteHost === LOOPBACK_HOST
      ? join(folder, `fwd-${remotePort}.sock`)
      : join(
          folder,
          `fwd-${new Bun.CryptoHasher('sha256').update(forwardKey(remotePort, remoteHost)).digest('hex').slice(0, 16)}.sock`,
        );
  return path.length <= MAX_SOCKET_PATH_CHARS ? path : null;
};

// The `-L` operand: bind the socket, reach the host's port from the server.
export const forwardOperand = (
  socketPath: string,
  remotePort: number,
  remoteHost: string = LOOPBACK_HOST,
): string => `${socketPath}:${remoteHost}:${remotePort}`;

export const forwardSpecProblem = (spec: ForwardSpec): string | null => {
  if (!isForwardablePort(spec.remotePort)) return 'the port must be 1 to 65535';
  if (spec.remoteHost !== undefined && !isForwardableHost(spec.remoteHost)) {
    return 'the host must be a host name or IPv4 address';
  }
  if (!Number.isInteger(spec.timeoutMs) || spec.timeoutMs <= 0) {
    return 'timeoutMs must be a positive whole number';
  }
  return null;
};
