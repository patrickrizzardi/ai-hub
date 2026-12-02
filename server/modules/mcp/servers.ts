import { BaseError, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import AgentMcpServer from '../../database/models/AgentMcpServer';
import McpServer from '../../database/models/McpServer';
import { McpServerCreateSchema, McpServerPatchSchema } from '../../../shared/validation/McpServer';
import type { McpServerView, McpTestResult } from '../../../shared/validation/McpServer';
import { LibraryError } from '../library/errors';
import { publishRowUpdated } from '../library/rowUpdated';
import { SecretOpenError } from '../secrets/crypto';
import { recordEvents } from '../secrets/events';
import { constraintOf, statementFreeError } from '../secrets/guarded';
import { SecretsError } from '../secrets/errors';
import {
  eventOf,
  findSecretRow,
  insertSecret,
  oneTestAtATime,
  plainRow,
  readMcpKey,
  replaceValue,
} from '../secrets/store';
import { connectRemote } from './remoteClient';

/*
 * The remote MCP servers a user added (shared/validation/McpServer.ts has every route and answer).
 * Every function takes the caller's userId and filters on it, so another user's server is the same
 * 'notFound' as one that does not exist.
 *
 * A server's API key is a sealed secret of kind `mcp` (secrets/store.ts): sealed here through the
 * store's insertSecret and replaceValue, opened only by the store's readMcpKey, for a Test (below)
 * and for a turn's connection (turnServers.ts). Nothing here, and nothing that answers a request or
 * writes a log line, holds the text past the call that sets or opens it. A database error from a
 * write is replaced before it leaves (guardedWrite): Sequelize's errors carry the statement's
 * parameters, which hold the ciphertext.
 */

const NAME_TAKEN = 'You already have an MCP server with that name';
const noSuchServer = (): LibraryError => new LibraryError('No such MCP server', 'notFound');

// A write's database error replaced by one that holds nothing of the statement.
const guardedWrite = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    if (
      error instanceof UniqueConstraintError &&
      constraintOf(error) === 'mcpServers_userId_name_key'
    ) {
      throw new LibraryError(NAME_TAKEN, 'conflict');
    }
    throw statementFreeError('the MCP servers', error);
  }
};

// agentId lists by server, ascending; one query for any number of servers.
const attachedAgents = async (
  serverIds: Array<number>,
  transaction?: Transaction,
): Promise<Map<number, Array<number>>> => {
  const grouped = new Map<number, Array<number>>();
  if (serverIds.length === 0) return grouped;
  const links = await AgentMcpServer.findAll({
    where: { mcpServerId: serverIds },
    ...(transaction === undefined ? {} : { transaction }),
  });
  for (const link of links) {
    grouped.set(link.mcpServerId, [...(grouped.get(link.mcpServerId) ?? []), link.agentId]);
  }
  for (const agentIds of grouped.values()) agentIds.sort((a, b) => a - b);
  return grouped;
};

export const viewsOf = async (
  servers: Array<McpServer>,
  transaction?: Transaction,
): Promise<Array<McpServerView>> => {
  const agents = await attachedAgents(
    servers.map((server) => server.id),
    transaction,
  );
  return servers.map((server) => ({
    id: server.id,
    name: server.name,
    url: server.url,
    hasKey: server.secretId !== null,
    auth: server.secretId === null ? 'none' : 'key',
    oauthClientId: null,
    testedAt: server.testedAt?.toISOString() ?? null,
    testResult: server.testResult,
    agentIds: agents.get(server.id) ?? [],
  }));
};

// Tells the owner's open clients these servers were added or changed (RowUpdated.ts kind mcpServer).
// Never throws: it follows a write that has happened.
export const pushMcpServers = async (userId: number, serverIds: Array<number>): Promise<void> => {
  if (serverIds.length === 0) return;
  try {
    const servers = await McpServer.findAll({ where: { userId, id: serverIds } });
    for (const row of await viewsOf(servers)) {
      publishRowUpdated(userId, { type: 'rowUpdated', kind: 'mcpServer', row });
    }
  } catch (error) {
    console.error(`Pushing MCP servers ${serverIds.join(', ')} failed`, error);
  }
};

const ownServerOrThrow = async (userId: number, id: number): Promise<McpServer> => {
  const server = await McpServer.findOne({ where: { id, userId } });
  if (server === null) throw noSuchServer();
  return server;
};

// One of the user's servers, locked for the rest of the transaction.
const lockServer = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<McpServer> => {
  const server = await McpServer.findOne({
    where: { id, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (server === null) throw noSuchServer();
  return server;
};

const viewOfOne = async (server: McpServer): Promise<McpServerView> => {
  const [view] = await viewsOf([server]);
  if (view === undefined) throw new Error('An MCP server had no view');
  return view;
};

export const listMcpServers = async (userId: number): Promise<Array<McpServerView>> =>
  viewsOf(await McpServer.findAll({ where: { userId }, order: [['name', 'ASC']] }));

// The servers with these ids that are the user's, for an agent's reads (hub tools).
export const findMcpServers = async (
  userId: number,
  ids: Array<number>,
): Promise<Array<McpServer>> =>
  ids.length === 0
    ? []
    : McpServer.findAll({ where: { userId, id: ids }, order: [['name', 'ASC']] });

const keySecretName = (serverId: number): string => `MCP server ${serverId} key`;

// Seals `apiKey` as the server's secret, with its 'created' line, and points the server at it.
const attachKey = async (
  server: McpServer,
  apiKey: string,
  transaction: Transaction,
): Promise<McpServer> => {
  const secret = await insertSecret(transaction, {
    userId: server.userId,
    kind: 'mcp',
    name: keySecretName(server.id),
    value: apiKey,
  });
  await recordEvents(transaction, server.userId, [eventOf(plainRow(secret), 'created')]);
  return server.update({ secretId: secret.id }, { transaction });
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

export const createMcpServer = async (userId: number, input: unknown): Promise<McpServerView> => {
  const body = v.parse(McpServerCreateSchema, input);
  const created = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await McpServer.create(
        { userId, name: body.name, url: body.url },
        { transaction },
      );
      return body.apiKey === undefined ? server : attachKey(server, body.apiKey, transaction);
    }),
  );
  const view = await viewOfOne(created);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'mcpServer', row: view });
  return view;
};

/*
 * Edits a server. A new url or key is a different thing to have tested, so the last Test is
 * cleared with it. apiKey a string seals a new key (created on the first, replaced in place after),
 * null deletes the key and its secret; each writes its line in the secrets change log, in the same
 * transaction.
 */
export const updateMcpServer = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<McpServerView> => {
  const patch = v.parse(McpServerPatchSchema, input);
  const updated = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      let server = await lockServer(userId, id, transaction);
      const urlChanged = patch.url !== undefined && patch.url !== server.url;
      const keyChanged =
        patch.apiKey !== undefined && (patch.apiKey !== null || server.secretId !== null);
      server = await server.update(
        {
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.url === undefined ? {} : { url: patch.url }),
          ...(urlChanged || keyChanged ? { testedAt: null, testResult: null } : {}),
        },
        { transaction },
      );
      if (patch.apiKey === undefined) return server;
      if (patch.apiKey === null) {
        if (server.secretId === null) return server;
        const { secretId } = server;
        server = await server.update({ secretId: null }, { transaction });
        await dropKeySecret(userId, secretId, transaction);
        return server;
      }
      if (server.secretId === null) return attachKey(server, patch.apiKey, transaction);
      const secret = await findSecretRow(userId, server.secretId, transaction);
      await replaceValue(transaction, secret, patch.apiKey);
      await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'replaced')]);
      return server;
    }),
  );
  const view = await viewOfOne(updated);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'mcpServer', row: view });
  return view;
};

// Deletes the server with its attachments (the join rows cascade) and its key.
export const deleteMcpServer = async (userId: number, id: number): Promise<void> => {
  await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      await server.destroy({ transaction });
      if (server.secretId !== null) await dropKeySecret(userId, server.secretId, transaction);
    }),
  );
};

const UNREADABLE_KEY = "The stored API key can't be read with the hub's key. Enter the key again.";

/*
 * Opens a server's key for the hub's own connection: the text, null for a server with no key, or
 * the failure to show when the key will not open. Never an answer, a log line or stored past the
 * call that asked for it.
 */
export const openKeyOf = async (
  server: Pick<McpServer, 'userId' | 'secretId'>,
): Promise<{ ok: true; apiKey: string | null } | { ok: false; error: string }> => {
  if (server.secretId === null) return { ok: true, apiKey: null };
  try {
    return { ok: true, apiKey: await readMcpKey(server.userId, server.secretId) };
  } catch (error) {
    if (error instanceof SecretOpenError || error instanceof SecretsError) {
      return { ok: false, error: UNREADABLE_KEY };
    }
    throw error;
  }
};

/*
 * The Test: connects with the stored key, lists the tools, and stores the outcome (testedAt, and
 * testResult as the answer) on the server, pushing its row. A server that cannot be reached or
 * refuses the key is an answer with ok false and `error`, not a thrown error. The outcome is stored
 * only while the server still has the url and key that were tested; one edited meanwhile keeps the
 * cleared Test of its edit. One Test at a time per server: a second while one runs is a 'conflict'.
 * Costs one connection and one request per page of the server's tools.
 */
export const testMcpServer = async (userId: number, id: number): Promise<McpTestResult> => {
  const server = await ownServerOrThrow(userId, id);
  const result = await oneTestAtATime(
    `mcp:${server.id}`,
    'A Test of this MCP server is already running. Wait for its result.',
    async (): Promise<McpTestResult> => {
      const key = await openKeyOf(server);
      if (!key.ok) return { ok: false, tools: [], error: key.error };
      const connected = await connectRemote({
        name: server.name,
        url: server.url,
        apiKey: key.apiKey,
      });
      if (!connected.ok) return { ok: false, tools: [], error: connected.error };
      const { tools } = connected.connection;
      await connected.connection.close();
      return {
        ok: true,
        tools: tools.map(({ name, description }) => ({ name, description: description ?? '' })),
      };
    },
  );
  const [stored] = await McpServer.update(
    { testedAt: new Date(), testResult: result },
    { where: { id, userId, url: server.url, secretId: server.secretId } },
  );
  if (stored > 0) await pushMcpServers(userId, [id]);
  return result;
};

// Whether every id is one of the user's servers: an agent's attachments are checked with it.
export const countOwned = async (
  userId: number,
  ids: Array<number>,
  transaction: Transaction,
): Promise<number> =>
  ids.length === 0 ? 0 : McpServer.count({ where: { id: ids, userId }, transaction });
