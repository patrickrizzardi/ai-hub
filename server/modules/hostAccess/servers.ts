import { BaseError, QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Server from '../../database/models/Server';
import {
  MAX_SERVERS_PER_USER,
  ServerCreateSchema,
  ServerKeyInputSchema,
  ServerPatchSchema,
} from '../../../shared/validation/Server';
import type { ServerTarget, ServerView } from '../../../shared/validation/Server';
import { SecretOpenError } from '../secrets/crypto';
import { recordEvents } from '../secrets/events';
import { constraintOf, statementFreeError } from '../secrets/guarded';
import {
  eventOf,
  findSecretRow,
  insertSecret,
  plainRow,
  readServerKey,
  replaceValue,
} from '../secrets/store';
import { SecretsError } from '../secrets/errors';
import { ServersError, serverNotFound } from './serversErrors';
import { readPrivateKey } from './keyFingerprint';
import { sshEnabledFor } from './sshSwitch';

/*
 * The servers a user added (shared/validation/Server.ts has every route and answer). Every
 * function takes the caller's userId and filters on it, so another user's server is the same
 * 'serverNotFound' as one that does not exist.
 *
 * A server's private key is a sealed secret of kind `server` (secrets/store.ts): sealed here
 * through the store's insertSecret and replaceValue, opened only by the store's readServerKey, for
 * targetOf alone. Nothing here, and nothing that answers a request or writes a log line, holds the
 * text past the call that sets it. A database error from a write is replaced before it leaves
 * (guardedWrite): Sequelize's errors carry the statement's parameters, which hold the ciphertext.
 */

export interface ServerCredential {
  privateKey: string;
}

export const viewOf = (server: Server): ServerView => ({
  id: server.id,
  name: server.name,
  host: server.host,
  port: server.port,
  sshUser: server.sshUser,
  hasKey: server.keySecretId !== null,
  keyFingerprint: server.keyFingerprint,
  hostKey: server.hostKey,
  hostKeyConfirmedAt: server.hostKeyConfirmedAt?.toISOString() ?? null,
  hostKeyChangedAt: server.hostKeyChangedAt?.toISOString() ?? null,
  riskAcknowledgedAt: server.riskAcknowledgedAt?.toISOString() ?? null,
  loginUid: server.loginUid,
  loginUidCheckedAt: server.loginUidCheckedAt?.toISOString() ?? null,
  createdAt: server.createdAt.toISOString(),
  updatedAt: server.updatedAt.toISOString(),
});

// A write's database error replaced by one that holds nothing of the statement.
const guardedWrite = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    const constraint = constraintOf(error);
    if (error instanceof UniqueConstraintError && constraint === 'servers_userId_name_key') {
      throw new ServersError('You already have a server with that name', 'conflict', 'nameTaken');
    }
    throw statementFreeError('the servers', error);
  }
};

// One of the user's servers, locked for the rest of the transaction.
const lockServer = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<Server> => {
  const server = await Server.findOne({
    where: { id, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (server === null) throw serverNotFound();
  return server;
};

const ownServerOrThrow = async (userId: number, id: number): Promise<Server> => {
  const server = await Server.findOne({ where: { id, userId } });
  if (server === null) throw serverNotFound();
  return server;
};

export const listServers = async (userId: number): Promise<Array<ServerView>> =>
  (await Server.findAll({ where: { userId }, order: [['name', 'ASC']] })).map(viewOf);

export const findServer = async (userId: number, id: number): Promise<ServerView> =>
  viewOf(await ownServerOrThrow(userId, id));

// Whether the server exists and is the user's: the seam the grants and the connector ask.
export const ownServer = async (userId: number, serverId: number): Promise<boolean> =>
  (await Server.count({ where: { id: serverId, userId } })) > 0;

const acknowledgedAt = (acknowledged: boolean, already: Date | null): Date | null => {
  if (!acknowledged) return null;
  return already ?? new Date();
};

export const createServer = async (userId: number, input: unknown): Promise<ServerView> => {
  const body = v.parse(ServerCreateSchema, input);
  const created = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      // one writer at a time per user, so the cap holds under concurrent creates
      await sequelize.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, {
        bind: [`ai-hub:servers:${userId}`],
        type: QueryTypes.SELECT,
        transaction,
      });
      if ((await Server.count({ where: { userId }, transaction })) >= MAX_SERVERS_PER_USER) {
        throw new ServersError(
          `You can have at most ${MAX_SERVERS_PER_USER} servers`,
          'conflict',
          'tooManyServers',
        );
      }
      return Server.create(
        {
          userId,
          name: body.name,
          host: body.host,
          port: body.port,
          sshUser: body.sshUser,
          riskAcknowledgedAt: acknowledgedAt(body.riskAcknowledged, null),
        },
        { transaction },
      );
    }),
  );
  return viewOf(created);
};

/*
 * Edits a server. A new host, port or SSH user is a different login target, so the confirmed host
 * key and the login uid found for the old one are cleared with it, to be confirmed and tested
 * again. riskAcknowledged true stamps the time and keeps an earlier one.
 */
export const updateServer = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<ServerView> => {
  const patch = v.parse(ServerPatchSchema, input);
  const updated = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      const retargeted =
        (patch.host !== undefined && patch.host !== server.host) ||
        (patch.port !== undefined && patch.port !== server.port) ||
        (patch.sshUser !== undefined && patch.sshUser !== server.sshUser);
      return server.update(
        {
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.host === undefined ? {} : { host: patch.host }),
          ...(patch.port === undefined ? {} : { port: patch.port }),
          ...(patch.sshUser === undefined ? {} : { sshUser: patch.sshUser }),
          ...(patch.riskAcknowledged === undefined
            ? {}
            : {
                riskAcknowledgedAt: acknowledgedAt(
                  patch.riskAcknowledged,
                  server.riskAcknowledgedAt,
                ),
              }),
          ...(retargeted
            ? { hostKey: null, hostKeyConfirmedAt: null, loginUid: null, loginUidCheckedAt: null }
            : {}),
        },
        { transaction },
      );
    }),
  );
  return viewOf(updated);
};

const keySecretName = (serverId: number): string => `Server ${serverId} key`;

/*
 * Sets or replaces the server's private key (ServerKeyInputSchema): read first (keyFingerprint.ts
 * says what it is, or refuses it by name), then sealed as the server's secret of kind `server`,
 * created on the first call and replaced in place after, with its line in the secrets change log.
 * One transaction, so the fingerprint on the server is always the stored key's.
 */
export const setServerKey = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<ServerView> => {
  const { privateKey } = v.parse(ServerKeyInputSchema, input);
  const read = readPrivateKey(privateKey);
  const updated = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      if (server.keySecretId === null) {
        const secret = await insertSecret(transaction, {
          userId,
          kind: 'server',
          name: keySecretName(server.id),
          value: read.normalized,
        });
        await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'created')]);
        return server.update(
          { keySecretId: secret.id, keyFingerprint: read.fingerprint },
          { transaction },
        );
      }
      const secret = await findSecretRow(userId, server.keySecretId, transaction);
      await replaceValue(transaction, secret, read.normalized);
      await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'replaced')]);
      return server.update({ keyFingerprint: read.fingerprint }, { transaction });
    }),
  );
  return viewOf(updated);
};

// Removes the server's key (and its sealed secret); a server with no key answers as it is.
export const clearServerKey = async (userId: number, id: number): Promise<ServerView> => {
  const updated = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      const secretId = server.keySecretId;
      if (secretId === null) return server;
      const cleared = await server.update(
        { keySecretId: null, keyFingerprint: null },
        { transaction },
      );
      await dropKeySecret(userId, secretId, transaction);
      return cleared;
    }),
  );
  return viewOf(updated);
};

// Deletes the secret a server's key was, with its 'deleted' line; the server no longer points at it.
const dropKeySecret = async (
  userId: number,
  secretId: number,
  transaction: Transaction,
): Promise<void> => {
  const secret = await findSecretRow(userId, secretId, transaction);
  await secret.destroy({ transaction });
  await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'deleted')]);
};

// Deletes the server and, with it, its key.
export const deleteServer = async (userId: number, id: number): Promise<void> => {
  await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      await server.destroy({ transaction });
      if (server.keySecretId !== null) await dropKeySecret(userId, server.keySecretId, transaction);
    }),
  );
};

const stillUnusable = (message: string, code: ServersError['code']): ServersError =>
  new ServersError(message, 'conflict', code);

// The server's stored private key, opened; a key this hub cannot open is a named refusal.
const openKeyOf = async (server: Server): Promise<string> => {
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

/*
 * What a connector needs to log in to one server: the target, and the opened private key, for the
 * hub's own server side only (never an answer, never a log line, never stored past the call). Refused
 * with a named ServersError unless the server is the user's, the user's SSH switch is on, the user
 * has acknowledged the risk on this server, and a key is set. The host key may still be null: the
 * connection test that confirms it runs through this too. `address` is the host as stored; the
 * address policy vets it before the connect.
 */
export const targetOf = async (
  userId: number,
  serverId: number,
): Promise<{ target: ServerTarget; credential: ServerCredential }> => {
  const server = await ownServerOrThrow(userId, serverId);
  if (!(await sshEnabledFor(userId))) {
    throw stillUnusable(
      'SSH is switched off. Turn it on in Settings › Toolchains › SSH.',
      'sshDisabled',
    );
  }
  if (server.riskAcknowledgedAt === null) {
    throw stillUnusable(
      `Server "${server.name}" is not usable until you acknowledge the risk on it`,
      'riskNotAcknowledged',
    );
  }
  if (server.keySecretId === null) {
    throw stillUnusable(`Server "${server.name}" has no private key yet`, 'noKey');
  }
  const privateKey = await openKeyOf(server);
  return {
    target: {
      userId,
      serverId: server.id,
      address: server.host,
      hostKeyAlias: `hub-server-${userId}-${server.id}`,
      port: server.port,
      sshUser: server.sshUser,
      hostKey: server.hostKey,
      adapter: 'direct',
    },
    credential: { privateKey },
  };
};
