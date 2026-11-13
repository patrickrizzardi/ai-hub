import type Server from '../../database/models/Server';
import { SecretOpenError } from '../secrets/crypto';
import { SecretsError } from '../secrets/errors';
import { readServerKey } from '../secrets/store';
import { ServersError } from './serversErrors';

/*
 * Opens a server's stored private key, for the connector alone (serverConnector.ts, and servers.ts
 * targetOf). The text is never an answer, a log line or stored past the call that asked for it. A key
 * this hub cannot open is a named refusal, not an exception about the secrets store.
 */

export const stillUnusable = (message: string, code: ServersError['code']): ServersError =>
  new ServersError(message, 'conflict', code);

export const openKeyOf = async (server: Server): Promise<string> => {
  if (server.keySecretId === null) throw new Error('A server with no key has none to open');
  try {
    return await readServerKey(server.userId, server.keySecretId);
  } catch (error) {
    if (error instanceof SecretOpenError || error instanceof SecretsError) {
      throw stillUnusable(
        `The private key of server "${server.name}" can't be read with the hub's key. Set it again.`,
        'keyUnopenable',
      );
    }
    throw error;
  }
};
