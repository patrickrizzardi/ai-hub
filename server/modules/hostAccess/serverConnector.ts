import Server from '../../database/models/Server';
import { createDirectSsh } from './directSsh';
import type { DirectSshConnector } from './directSsh';
import { openKeyOf } from './serverKey';
import { ServersError } from './serversErrors';
import { failed, succeeded } from './transport';
import type { Result } from './transport';

/*
 * The hub's one ServerConnector (directSsh.ts), shared by the ssh tool and by every place that must
 * end a server's connections: connections are kept per server, so a second connector would hold
 * connections nothing could close. Made on first use. Its private key is read from the secrets store
 * when a connection is made (serverKey.ts), never earlier and never kept.
 */

const loadPrivateKey = async (target: {
  userId: number;
  serverId: number;
}): Promise<Result<string>> => {
  try {
    const server = await Server.findOne({
      where: { id: target.serverId, userId: target.userId },
    });
    if (server === null) {
      return failed({ kind: 'notConfigured', detail: 'the server no longer exists' });
    }
    if (server.keySecretId === null) {
      return failed({ kind: 'notConfigured', detail: 'the server has no private key' });
    }
    return succeeded(await openKeyOf(server));
  } catch (error) {
    // a ServersError's message is written to be shown; anything else is named, not described
    return failed({
      kind: 'notConfigured',
      detail: error instanceof ServersError ? error.message : 'the private key could not be read',
    });
  }
};

let connector: DirectSshConnector | null = null;

export const serverConnector = (): DirectSshConnector => {
  connector ??= createDirectSsh({ loadPrivateKey });
  return connector;
};

// Ends the server's open connection, if any: its key, host, user or port changed, or it was deleted.
export const closeServerConnections = async (userId: number, serverId: number): Promise<void> => {
  if (connector !== null) await connector.closeServer(userId, serverId);
};

// Ends every connection: the hub is stopping.
export const closeAllServerConnections = async (): Promise<void> => {
  if (connector !== null) await connector.closeAll();
};

/*
 * Ends every connection when the hub is told to stop (SIGINT, SIGTERM), so no ssh-agent holding a
 * server's key outlives it. Like the editors' handler (editor/editors.ts stopEditorsOnSignals): once
 * done it hands the signal back when no other handler is left, so the hub still exits.
 */
export const closeServerConnectionsOnSignals = (): void => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = (): void => {
      closeAllServerConnections()
        .finally(() => {
          process.off(signal, handler);
          if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
        })
        .catch((error: unknown) => {
          console.error('Closing the server connections at shutdown failed', error);
        });
    };
    process.on(signal, handler);
  }
};
