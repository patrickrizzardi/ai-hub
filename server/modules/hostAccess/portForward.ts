import { join } from 'node:path';

/*
 * One local forward on a server's ControlMaster: a unix socket in the connection's hub-only folder
 * (workFolder.ts) that ssh connects to 127.0.0.1:<remotePort> on the server for every client of the
 * socket. A unix socket, not a loopback TCP port, on purpose: a TCP port is reachable from any
 * sandbox on the hub host, a socket in the hub-only folder only from the hub, so no agent can
 * reach the forwarded service except through the hub (an MCP server of the owner's, mcp/tunnel.ts).
 *
 * The forward is asked of the master by a mux client (`ssh -O forward`, `-O cancel`): the master's
 * own ClearAllForwardings only clears forwards from its own options, a mux request is not one.
 * The forward ends with the master, which removes the folder and so the socket.
 */

// the longest a unix socket path may be on Linux (sun_path is 108 bytes with the terminating NUL)
const MAX_SOCKET_PATH_CHARS = 107;
// the only host a forward may reach: the server itself, never another machine behind it
const REMOTE_HOST = '127.0.0.1';

export interface ForwardSpec {
  // 1-65535, the port the service listens on, on the server's loopback
  remotePort: number;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface ForwardedSocket {
  socketPath: string;
}

export const isForwardablePort = (port: number): boolean =>
  Number.isInteger(port) && port >= 1 && port <= 65_535;

// The socket's path in the connection folder, or null when it would be too long for a unix socket.
export const forwardSocketPath = (folder: string, remotePort: number): string | null => {
  const path = join(folder, `fwd-${remotePort}.sock`);
  return path.length <= MAX_SOCKET_PATH_CHARS ? path : null;
};

// The `-L` operand: bind the socket, reach the server's loopback port.
export const forwardOperand = (socketPath: string, remotePort: number): string =>
  `${socketPath}:${REMOTE_HOST}:${remotePort}`;
