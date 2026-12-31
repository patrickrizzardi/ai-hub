import { BaseError, Op, QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import McpServer from '../../database/models/McpServer';
import Server from '../../database/models/Server';
import {
  MAX_SERVERS_PER_USER,
  ServerCreateSchema,
  ServerKeyInputSchema,
  ServerPatchSchema,
} from '../../../shared/validation/Server';
import type { ServerTarget, ServerView } from '../../../shared/validation/Server';
import { publishRowUpdated } from '../library/rowUpdated';
import { recordEvents } from '../secrets/events';
import { constraintOf, statementFreeError } from '../secrets/guarded';
import { eventOf, findSecretRow, insertSecret, plainRow, replaceValue } from '../secrets/store';
import { ServersError, serverNotFound } from './serversErrors';
import { readPrivateKey } from './keyFingerprint';
import { openKeyOf, stillUnusable } from './serverKey';
import { closeServerConnections } from './serverConnector';
import { sshEnabledFor } from './sshSwitch';
import { findOwned } from '../findOwned';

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

// Tells the owner's open clients the server was added or changed (RowUpdated.ts kind server).
export const publishServer = (userId: number, view: ServerView): void => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'server', row: view });
};

// A write's database error replaced by one that holds nothing of the statement.
export const guardedWrite = async <T>(work: () => Promise<T>): Promise<T> => {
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
export const lockServer = async (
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

export const ownServerOrThrow = async (userId: number, id: number): Promise<Server> => {
  const server = await findOwned(Server, { id, userId }, serverNotFound);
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
  const view = viewOf(created);
  publishServer(userId, view);
  return view;
};

/*
 * Edits a server. A new host, port or SSH user is a different login target, so the host key (the
 * pin, its confirmation and any change mark) and the login uid found for the old one are cleared
 * with it, to be confirmed and tested again, and the server's open connections are ended. riskAcknowledged true stamps the time and keeps an earlier one.
 */
export const updateServer = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<ServerView> => {
  const patch = v.parse(ServerPatchSchema, input);
  const { updated, retargeted } = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      const targetChanged =
        (patch.host !== undefined && patch.host !== server.host) ||
        (patch.port !== undefined && patch.port !== server.port) ||
        (patch.sshUser !== undefined && patch.sshUser !== server.sshUser);
      const changed = await server.update(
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
          ...(targetChanged
            ? {
                hostKey: null,
                hostKeyConfirmedAt: null,
                hostKeyChangedAt: null,
                loginUid: null,
                loginUidCheckedAt: null,
              }
            : {}),
        },
        { transaction },
      );
      return { updated: changed, retargeted: targetChanged };
    }),
  );
  // a connection kept for the old target would go on running commands there
  if (retargeted) await closeServerConnections(userId, id);
  const view = viewOf(updated);
  publishServer(userId, view);
  return view;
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
  // a connection logged in with the old key would go on running commands with it
  await closeServerConnections(userId, id);
  const view = viewOf(updated);
  publishServer(userId, view);
  return view;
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
  await closeServerConnections(userId, id);
  const view = viewOf(updated);
  publishServer(userId, view);
  return view;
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

// Deletes the server and, with it, its key; refused (409 usedByMcpServer) while an MCP server runs on it.
export const deleteServer = async (userId: number, id: number): Promise<void> => {
  await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      const tunnelled = await McpServer.findAll({
        where: { userId, [Op.or]: [{ sshServerId: id }, { bastionServerId: id }] },
        order: [['name', 'ASC']],
        transaction,
      });
      if (tunnelled.length > 0) {
        throw new ServersError(
          `Server "${server.name}" is in use: MCP ${tunnelled.length === 1 ? 'server' : 'servers'} ${tunnelled.map(({ name }) => `"${name}"`).join(', ')} ${tunnelled.length === 1 ? 'uses' : 'use'} it (running on it or reaching a database through it). Delete ${tunnelled.length === 1 ? 'it' : 'them'} first`,
          'conflict',
          'usedByMcpServer',
        );
      }
      await server.destroy({ transaction });
      if (server.keySecretId !== null) await dropKeySecret(userId, server.keySecretId, transaction);
    }),
  );
  await closeServerConnections(userId, id);
};

/*
 * The target of a login to one server, with the checks that make it usable and no key opened: refused
 * with a named ServersError unless the server is the user's, the user's SSH switch is on, and a key is
 * set. The risk box (riskAcknowledgedAt) is advice the UI shows, not a gate. `address` is the host as stored; the
 * address policy vets it before the connect. The host key is the pin only while it is confirmed:
 * after a connection found a different key the old pin stays on the row but is not confirmed, and
 * the target then has none, so the connector refuses the connection until it is confirmed again.
 */
export const usableTarget = async (userId: number, serverId: number): Promise<ServerTarget> => {
  const server = await ownServerOrThrow(userId, serverId);
  if (!(await sshEnabledFor(userId))) {
    throw stillUnusable(
      'SSH is switched off. Turn it on in Settings › Toolchains › SSH.',
      'sshDisabled',
    );
  }
  if (server.keySecretId === null) {
    throw stillUnusable(`Server "${server.name}" has no private key yet`, 'noKey');
  }
  return {
    userId,
    serverId: server.id,
    address: server.host,
    hostKeyAlias: `hub-server-${userId}-${server.id}`,
    port: server.port,
    sshUser: server.sshUser,
    hostKey: server.hostKeyConfirmedAt === null ? null : server.hostKey,
    adapter: 'direct',
  };
};

// usableTarget and the opened private key, for the hub's own server side only (never an answer,
// never a log line, never stored past the call).
export const targetOf = async (
  userId: number,
  serverId: number,
): Promise<{ target: ServerTarget; credential: ServerCredential }> => {
  const target = await usableTarget(userId, serverId);
  const privateKey = await openKeyOf(await ownServerOrThrow(userId, serverId));
  return { target, credential: { privateKey } };
};
