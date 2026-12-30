import Server from '../../database/models/Server';
import McpServer from '../../database/models/McpServer';
import { mcpSshUrl } from '../../../shared/validation/McpServer';
import type { McpSsh } from '../../../shared/validation/McpServer';
import { LibraryError } from '../library/errors';
import type { DatabaseRef } from './database/entry';
import { serverConnector } from '../hostAccess/serverConnector';
import { sshEnabledFor } from '../hostAccess/sshSwitch';
import { findOwned } from '../findOwned';

/*
 * The checks and the clean-up around "this MCP server runs on one of the owner's SSH servers"
 * (McpServer.ts `ssh`, migration 150). The checks run when the place is saved; tunnel.ts repeats the
 * ones that can change (the SSH switch, the key, the host key) on every request.
 */

export const noSuchSshServer = (): LibraryError => new LibraryError('No such server', 'notFound');

/*
 * Why the owner's SSH server cannot carry an MCP server yet, as a 409 that says what to do, or a
 * 404 when it is not the owner's (as one that does not exist). Gate for saving `ssh`: with the SSH
 * switch off, or no key, or no confirmed host key, the hub could not tunnel, so a server saved
 * against it would only fail later. O(1): three reads.
 */
export const assertTunnelable = async (userId: number, serverId: number): Promise<void> => {
  const server = await findOwned(Server, { id: serverId, userId }, noSuchSshServer);
  if (!(await sshEnabledFor(userId))) {
    throw new LibraryError(
      'SSH is switched off. Turn it on in Settings › Toolchains › SSH.',
      'conflict',
    );
  }
  if (server.keySecretId === null) {
    throw new LibraryError(`Server "${server.name}" has no private key yet`, 'conflict');
  }
  if (server.hostKeyConfirmedAt === null) {
    throw new LibraryError(
      `The host key of server "${server.name}" is not confirmed yet. Confirm it on the server's page`,
      'conflict',
    );
  }
};

/*
 * The address columns of a server: its place on an SSH server with the url derived from it, or the
 * https url of a hosted one (and no place). The schemas allow exactly one of the two, so neither is
 * a bug in the caller, not an input.
 */
export const addressColumns = (
  url: string | undefined,
  ssh: McpSsh | null,
): Pick<McpServer, 'url' | 'sshServerId' | 'sshPort' | 'sshPath'> => {
  if (ssh !== null) {
    return {
      url: mcpSshUrl(ssh),
      sshServerId: ssh.serverId,
      sshPort: ssh.port,
      sshPath: ssh.path,
    };
  }
  if (url === undefined) throw new Error('An MCP server needs a url or a place on an SSH server');
  return { url, sshServerId: null, sshPort: null, sshPath: null };
};

export const placeOf = (
  server: Pick<McpServer, 'sshServerId' | 'sshPort' | 'sshPath'>,
): McpSsh | null =>
  server.sshServerId === null || server.sshPort === null || server.sshPath === null
    ? null
    : { serverId: server.sshServerId, port: server.sshPort, path: server.sshPath };

/*
 * Ends the forward to a port when no MCP server runs on it any more (one was deleted, moved or made
 * a hosted server): a forward is shared by every MCP server of one SSH server and port, so it ends
 * only with the last. The connection itself stays, it is the ssh tool's too. Never throws: it
 * follows a write that has happened, and a forward that is left is ended with its connection.
 */
export const releaseTunnel = async (userId: number, place: McpSsh | null): Promise<void> => {
  if (place === null) return;
  try {
    const stillUsed = await McpServer.count({
      where: { userId, sshServerId: place.serverId, sshPort: place.port },
    });
    if (stillUsed === 0) await serverConnector().cancelForward(userId, place.serverId, place.port);
  } catch (error) {
    console.error(`Ending the forward of SSH server ${place.serverId} failed`, error);
  }
};

export const releaseDatabaseForward = async (
  userId: number,
  released: DatabaseRef | null,
): Promise<void> => {
  if (released === null || released.bastionServerId === null) return;
  try {
    const stillUsed = await McpServer.count({
      where: {
        userId,
        bastionServerId: released.bastionServerId,
        databaseHost: released.host,
        databasePort: released.port,
      },
    });
    if (stillUsed === 0) {
      await serverConnector().cancelForward(
        userId,
        released.bastionServerId,
        released.port,
        released.host,
      );
    }
  } catch (error) {
    console.error(`Ending the forward of SSH server ${released.bastionServerId} failed`, error);
  }
};
