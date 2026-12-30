import { BaseError, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import AgentMcpServer from '../../database/models/AgentMcpServer';
import McpServer from '../../database/models/McpServer';
import { McpServerCreateSchema, McpServerPatchSchema } from '../../../shared/validation/McpServer';
import type {
  McpAuthMode,
  McpConnectResult,
  McpOAuth,
  McpServerPatch,
  McpServerView,
  McpTestResult,
} from '../../../shared/validation/McpServer';
import { LibraryError } from '../library/errors';
import { publishRowUpdated } from '../library/rowUpdated';
import { recordEvents } from '../secrets/events';
import { constraintOf, statementFreeError } from '../secrets/guarded';
import {
  eventOf,
  findSecretRow,
  insertSecret,
  oneTestAtATime,
  openMcpSecretIn,
  plainRow,
  replaceValue,
} from '../secrets/store';
import { SecretOpenError } from '../secrets/crypto';
import { McpConnectError } from './errors';
import { literalAddressRefusal } from './guardedFetch';
import { connectServer } from './connectServer';
import { proxyServer } from './proxyServer';
import type { RemoteConnection } from './remoteClient';
import type { RemoteMcpRef } from './turnServers';
import {
  addressColumns,
  assertTunnelable,
  placeOf,
  releaseDatabaseForward,
  releaseTunnel,
} from './sshPlace';
import { databaseColumns, databaseRefOf, databaseViewOf } from './database/entry';
import { testDatabaseEntry } from './database/testEntry';
import { readState, sealableState } from './oauthState';
import { summarizeSignIns, summaryOf } from './oauthSummary';
import type { OAuthState } from './oauthState';

/*
 * The remote MCP servers a user added (shared/validation/McpServer.ts has every route and answer).
 * Every function takes the caller's userId and filters on it, so another user's server is the same
 * 'notFound' as one that does not exist.
 *
 * A server's API key is a sealed secret of kind `mcp` (secrets/store.ts): sealed here through the
 * store's insertSecret and replaceValue, opened only by bearerToken.ts, for a Test (below) and for
 * a turn's connection (turnServers.ts). An OAuth sign-in is one more such secret (oauthState.ts: the
 * client secret and refresh token, with the access token bearerToken.ts renews and caches in it),
 * and a server has a key or an OAuth sign-in, never both. Nothing here, and nothing that answers a request or
 * writes a log line, holds the text past the call that sets or opens it. A database error from a
 * write is replaced before it leaves (guardedWrite): Sequelize's errors carry the statement's
 * parameters, which hold the ciphertext.
 */

const NAME_TAKEN = 'You already have an MCP server with that name';
export const noSuchServer = (): LibraryError => new LibraryError('No such MCP server', 'notFound');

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

const authOf = (server: Pick<McpServer, 'secretId' | 'oauthSecretId'>): McpAuthMode => {
  if (server.oauthSecretId !== null) return 'oauth';
  return server.secretId === null ? 'none' : 'key';
};

export const viewsOf = async (
  servers: Array<McpServer>,
  transaction?: Transaction,
): Promise<Array<McpServerView>> => {
  const agents = await attachedAgents(
    servers.map((server) => server.id),
    transaction,
  );
  const signIns = await summarizeSignIns(servers, transaction);
  return servers.map((server) => ({
    id: server.id,
    name: server.name,
    url: server.url,
    ssh: placeOf(server),
    database: databaseViewOf(server),
    hasKey: server.secretId !== null,
    auth: authOf(server),
    oauthClientId: server.oauthClientId,
    oauthClientSecretHeld: summaryOf(signIns, server.id).clientSecretHeld,
    oauthExpiresAt: summaryOf(signIns, server.id).expiresAt,
    oauthRenewable: summaryOf(signIns, server.id).renewable,
    oauthSettings: server.oauthSettings,
    oauthConnectResult: server.oauthConnectResult,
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

export const ownServerOrThrow = async (userId: number, id: number): Promise<McpServer> => {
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
export const findMcpRunRefs = async (
  userId: number,
  ids: Array<number>,
): Promise<Array<RemoteMcpRef>> =>
  (await findMcpServers(userId, ids)).map((server) => ({
    id: server.id,
    userId: server.userId,
    name: server.name,
    url: server.url,
    secretId: server.secretId,
    oauthSecretId: server.oauthSecretId,
    sshServerId: server.sshServerId,
    sshPort: server.sshPort,
    database: databaseRefOf(server),
  }));

export const findMcpServers = async (
  userId: number,
  ids: Array<number>,
): Promise<Array<McpServer>> =>
  ids.length === 0
    ? []
    : McpServer.findAll({ where: { userId, id: ids }, order: [['name', 'ASC']] });

const keySecretName = (serverId: number): string => `MCP server ${serverId} key`;
const oauthSecretName = (serverId: number): string => `MCP server ${serverId} OAuth sign-in`;

// A freshly pasted sign-in: no access token yet, so the first connection renews.
const pastedState = (oauth: McpOAuth): OAuthState => ({
  clientSecret: oauth.clientSecret,
  refreshToken: oauth.refreshToken,
  accessToken: null,
  accessExpiresAt: null,
});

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

// The same for an OAuth sign-in: the client ID on the server, the rest sealed in its secret. The last
// Connect's result is about the sign-in that was there, so it goes with it (a Connect that succeeds
// saves its own result after this).
const attachOAuth = async (
  server: McpServer,
  clientId: string,
  state: OAuthState,
  transaction: Transaction,
): Promise<McpServer> => {
  const secret = await insertSecret(transaction, {
    userId: server.userId,
    kind: 'mcp',
    name: oauthSecretName(server.id),
    value: sealableState(state),
  });
  await recordEvents(transaction, server.userId, [eventOf(plainRow(secret), 'created')]);
  return server.update(
    { oauthSecretId: secret.id, oauthClientId: clientId, oauthConnectResult: null },
    { transaction },
  );
};

// Deletes the secret a server's key or OAuth sign-in was, with its 'deleted' line; the server no
// longer points at it.
const dropKeySecret = async (
  userId: number,
  secretId: number,
  transaction: Transaction,
): Promise<void> => {
  const secret = await findSecretRow(userId, secretId, transaction);
  await secret.destroy({ transaction });
  await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'deleted')]);
};

const assertBastion = async (
  userId: number,
  bastionServerId: number | null | undefined,
): Promise<void> => {
  if (bastionServerId !== null && bastionServerId !== undefined) {
    await assertTunnelable(userId, bastionServerId);
  }
};

const assertAddressAllowed = (url: string | undefined): void => {
  const refusal = url === undefined ? null : literalAddressRefusal(url);
  if (refusal !== null) throw new McpConnectError(`refused: ${refusal}`, 'invalid');
};

export const createMcpServer = async (userId: number, input: unknown): Promise<McpServerView> => {
  const body = v.parse(McpServerCreateSchema, input);
  assertAddressAllowed(body.url);
  const ssh = body.ssh ?? null;
  if (ssh !== null) await assertTunnelable(userId, ssh.serverId);
  await assertBastion(userId, body.database?.bastionServerId);
  const created = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await McpServer.create(
        {
          userId,
          name: body.name,
          ...(body.database === undefined
            ? addressColumns(body.url, ssh)
            : databaseColumns(body.database)),
          ...(body.oauthSettings === undefined ? {} : { oauthSettings: body.oauthSettings }),
        },
        { transaction },
      );
      if (body.oauth !== undefined) {
        return attachOAuth(server, body.oauth.clientId, pastedState(body.oauth), transaction);
      }
      const secretText = body.apiKey ?? body.database?.password;
      return secretText === undefined ? server : attachKey(server, secretText, transaction);
    }),
  );
  const view = await viewOfOne(created);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'mcpServer', row: view });
  return view;
};

/*
 * The patch's sign-in changes on a locked server, in this order so the database never sees a key and
 * an OAuth sign-in at once: what goes first (a key the patch removes or an OAuth sign-in replaces,
 * and the reverse), then what is set (created on the first, replaced in place after).
 */
const applySignIn = async (
  locked: McpServer,
  patch: Pick<McpServerPatch, 'apiKey' | 'oauth'>,
  transaction: Transaction,
): Promise<McpServer> => {
  let server = locked;
  const { userId } = server;
  const dropsKey = patch.apiKey === null || (patch.oauth !== undefined && patch.oauth !== null);
  const dropsOAuth = patch.oauth === null || (patch.apiKey !== undefined && patch.apiKey !== null);
  if (dropsKey && server.secretId !== null) {
    const { secretId } = server;
    server = await server.update({ secretId: null }, { transaction });
    await dropKeySecret(userId, secretId, transaction);
  }
  if (dropsOAuth && server.oauthSecretId !== null) {
    const { oauthSecretId } = server;
    server = await server.update(
      { oauthSecretId: null, oauthClientId: null, oauthConnectResult: null },
      { transaction },
    );
    await dropKeySecret(userId, oauthSecretId, transaction);
  }
  if (patch.apiKey !== undefined && patch.apiKey !== null) {
    if (server.secretId === null) return attachKey(server, patch.apiKey, transaction);
    const secret = await findSecretRow(userId, server.secretId, transaction);
    await replaceValue(transaction, secret, patch.apiKey);
    await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'replaced')]);
  }
  if (patch.oauth !== undefined && patch.oauth !== null) {
    if (server.oauthSecretId === null) {
      return attachOAuth(server, patch.oauth.clientId, pastedState(patch.oauth), transaction);
    }
    const secret = await findSecretRow(userId, server.oauthSecretId, transaction);
    await replaceValue(transaction, secret, sealableState(pastedState(patch.oauth)));
    await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'replaced')]);
    server = await server.update(
      { oauthClientId: patch.oauth.clientId, oauthConnectResult: null },
      { transaction },
    );
  }
  return server;
};

// What the patch writes to the server's own columns; `clearsTest` when what was tested changed.
const patchColumns = (
  server: McpServer,
  patch: McpServerPatch,
  clearsTest: boolean,
): Partial<McpServer> => ({
  ...(patch.name === undefined ? {} : { name: patch.name }),
  ...(patch.database === undefined ? {} : databaseColumns(patch.database)),
  ...(patch.ssh === undefined && patch.url === undefined
    ? {}
    : addressColumns(patch.url, patch.ssh ?? null)),
  ...(patch.oauthSettings === undefined ? {} : { oauthSettings: patch.oauthSettings }),
  ...(clearsTest || (patch.url !== undefined && patch.url !== server.url)
    ? { testedAt: null, testResult: null }
    : {}),
});

// Whether the patch replaces or removes a key or OAuth sign-in the server has (or sets a first one).
const signInChanges = (server: McpServer, patch: McpServerPatch): boolean =>
  (patch.apiKey !== undefined && (patch.apiKey !== null || server.secretId !== null)) ||
  (patch.oauth !== undefined && (patch.oauth !== null || server.oauthSecretId !== null));

const assertPatchFitsKind = (patch: McpServerPatch, isDatabase: boolean): void => {
  if (patch.database !== undefined && !isDatabase) {
    throw new LibraryError(
      'This server is not a database. Add the database as a new server',
      'conflict',
    );
  }
  if (
    isDatabase &&
    (patch.url !== undefined ||
      patch.ssh !== undefined ||
      patch.apiKey !== undefined ||
      patch.oauth !== undefined ||
      patch.oauthSettings !== undefined)
  ) {
    throw new LibraryError(
      'A database takes none of url, ssh, apiKey, oauth and oauthSettings: its login is database.username and database.password',
      'conflict',
    );
  }
};

/*
 * Edits a server. A new url, key or OAuth sign-in is a different thing to have tested, so the last
 * Test is cleared with it. apiKey a string seals a new key (created on the first, replaced in place
 * after), null deletes the key and its secret; oauth the same for the OAuth sign-in (a replaced one
 * starts with no cached access token). A server signs in one way: setting one deletes the other.
 * Each change writes its line in the secrets change log, in the same transaction.
 */
export const updateMcpServer = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<McpServerView> => {
  const patch = v.parse(McpServerPatchSchema, input);
  assertAddressAllowed(patch.url);
  if (patch.ssh !== undefined) await assertTunnelable(userId, patch.ssh.serverId);
  await assertBastion(userId, patch.database?.bastionServerId);
  const changed = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      let server = await lockServer(userId, id, transaction);
      const before = placeOf(server);
      const databaseBefore = databaseRefOf(server);
      assertPatchFitsKind(patch, databaseBefore !== null);
      const after = patch.ssh ?? (patch.url === undefined ? before : null);
      if (after !== null && ((patch.apiKey ?? null) !== null || (patch.oauth ?? null) !== null)) {
        throw new LibraryError(
          'A server that runs on an SSH server takes no apiKey or oauth: the service on its loopback has no sign-in',
          'conflict',
        );
      }
      const placeChanged = JSON.stringify(after) !== JSON.stringify(before);
      // a tunnelled server holds no sign-in (a database check): the old one goes before the place is set
      if (patch.ssh !== undefined) {
        server = await applySignIn(server, { apiKey: null, oauth: null }, transaction);
      }
      server = await server.update(
        patchColumns(
          server,
          patch,
          placeChanged || signInChanges(server, patch) || patch.database !== undefined,
        ),
        { transaction },
      );
      server = await applySignIn(
        server,
        patch.database === undefined ? patch : { apiKey: patch.database.password },
        transaction,
      );
      return {
        server,
        released: placeChanged ? before : null,
        releasedDatabase: patch.database === undefined ? null : databaseBefore,
      };
    }),
  );
  await releaseTunnel(userId, changed.released);
  await releaseDatabaseForward(userId, changed.releasedDatabase);
  const updated = changed.server;
  const view = await viewOfOne(updated);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'mcpServer', row: view });
  return view;
};

/*
 * Stores the sign-in a browser Connect got (oauthConnect.ts) on the server, in one transaction: the
 * client ID on the server and the client secret and tokens sealed in its OAuth secret (created, or
 * replaced in place), an API key it had deleted (a server signs in one way), the last Test cleared
 * (it was about the old sign-in), and the Connect's result saved. Null, with nothing written, when
 * the server is gone or no longer has `expectedUrl`: the tokens were issued for another address.
 * Pushes the row. Nothing of the state leaves the transaction.
 */
export const saveConnectedSignIn = async ({
  userId,
  id,
  expectedUrl,
  signIn,
  result,
}: {
  userId: number;
  id: number;
  expectedUrl: string;
  signIn: { clientId: string; state: OAuthState };
  result: McpConnectResult;
}): Promise<McpServerView | null> => {
  const saved = await guardedWrite(async () =>
    sequelize.transaction(async (transaction): Promise<McpServer | null> => {
      let server = await McpServer.findOne({
        where: { id, userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (server === null || server.url !== expectedUrl) return null;
      if (server.secretId !== null) {
        const { secretId } = server;
        server = await server.update({ secretId: null }, { transaction });
        await dropKeySecret(userId, secretId, transaction);
      }
      if (server.oauthSecretId === null) {
        server = await attachOAuth(server, signIn.clientId, signIn.state, transaction);
      } else {
        const secret = await findSecretRow(userId, server.oauthSecretId, transaction);
        await replaceValue(transaction, secret, sealableState(signIn.state));
        await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'replaced')]);
        server = await server.update({ oauthClientId: signIn.clientId }, { transaction });
      }
      return server.update(
        { testedAt: null, testResult: null, oauthConnectResult: result },
        { transaction },
      );
    }),
  );
  if (saved === null) return null;
  const view = await viewOfOne(saved);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'mcpServer', row: view });
  return view;
};

/*
 * Forgets the client secret stored with the server's OAuth sign-in, keeping its client ID and
 * tokens (the secret is write-only, so this is the owner's only way to take it back out). Idempotent:
 * a server with no sign-in or no client secret changes nothing. Otherwise the sealed sign-in is
 * rewritten in place under the server's row lock, a renewal's own lock, with a 'replaced' line in
 * the secrets change log, the last Test is cleared (the sign-in it tested changed) and the row is
 * pushed. Another user's or a missing server is 'notFound'; a sign-in that cannot be opened with
 * the hub's key is a 409 that says so, nothing written. Answers the whole view. One transaction, one
 * decryption.
 */
export const removeClientSecret = async (userId: number, id: number): Promise<McpServerView> => {
  const { server, changed } = await guardedWrite(async () =>
    sequelize.transaction(async (transaction): Promise<{ server: McpServer; changed: boolean }> => {
      const locked = await lockServer(userId, id, transaction);
      if (locked.oauthSecretId === null) return { server: locked, changed: false };
      const opened = await openMcpSecretIn(transaction, userId, locked.oauthSecretId).catch(
        (error: unknown) => {
          if (error instanceof SecretOpenError) return null;
          throw error;
        },
      );
      const state = opened === null ? null : readState(opened.value);
      if (opened === null || state === null) {
        throw new McpConnectError(
          "The stored OAuth sign-in can't be read with the hub's key. Connect again.",
          'conflict',
        );
      }
      if (state.clientSecret === null) return { server: locked, changed: false };
      await replaceValue(
        transaction,
        opened.secret,
        sealableState({ ...state, clientSecret: null }),
      );
      await recordEvents(transaction, userId, [eventOf(plainRow(opened.secret), 'replaced')]);
      const cleared = await locked.update({ testedAt: null, testResult: null }, { transaction });
      return { server: cleared, changed: true };
    }),
  );
  const view = await viewOfOne(server);
  if (changed) publishRowUpdated(userId, { type: 'rowUpdated', kind: 'mcpServer', row: view });
  return view;
};

// Saves how a Connect that failed ended, and pushes the row; a server gone meanwhile is no error.
export const saveConnectFailure = async (
  userId: number,
  id: number,
  result: McpConnectResult,
): Promise<void> => {
  const [changed] = await guardedWrite(async () =>
    McpServer.update({ oauthConnectResult: result }, { where: { id, userId } }),
  );
  if (changed > 0) await pushMcpServers(userId, [id]);
};

// Deletes the server with its attachments (the join rows cascade) and its key or OAuth sign-in, and ends
// the forward it ran on when no other MCP server uses that port.
export const deleteMcpServer = async (userId: number, id: number): Promise<void> => {
  const { place, database } = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, id, transaction);
      await server.destroy({ transaction });
      if (server.secretId !== null) await dropKeySecret(userId, server.secretId, transaction);
      if (server.oauthSecretId !== null) {
        await dropKeySecret(userId, server.oauthSecretId, transaction);
      }
      return { place: placeOf(server), database: databaseRefOf(server) };
    }),
  );
  await releaseTunnel(userId, place);
  await releaseDatabaseForward(userId, database);
};

export type SchemaTokenCounter = (
  server: McpSdkServerConfigWithInstance,
  userId: number,
) => Promise<number>;

const measuredSchemaTokens = async (
  server: McpServer,
  connection: RemoteConnection,
  countSchemaTokens: SchemaTokenCounter,
): Promise<number | null> => {
  if (connection.tools.length === 0) return 0;
  try {
    return await countSchemaTokens(proxyServer(server.name, connection), server.userId);
  } catch (error) {
    console.error(`Counting the tool schemas of MCP server ${server.id} failed`, error);
    return null;
  }
};

/*
 * The Test: connects with the stored key (or, for an OAuth server, an access token renewed first
 * when the cached one is missing or about to expire), lists the tools, and stores the outcome (testedAt, and
 * testResult as the answer) on the server, pushing its row. A server that cannot be reached or
 * refuses the key or sign-in is an answer with ok false and `error`, not a thrown error. The outcome is stored
 * only while the server still has the url and key that were tested; one edited meanwhile keeps the
 * cleared Test of its edit. One Test at a time per server: a second while one runs is a 'conflict'.
 * Costs one connection and one request per page of the server's tools.
 */
export const testMcpServer = async (
  userId: number,
  id: number,
  countSchemaTokens: SchemaTokenCounter,
): Promise<McpTestResult> => {
  const server = await ownServerOrThrow(userId, id);
  const result = await oneTestAtATime(
    `mcp:${server.id}`,
    'A Test of this MCP server is already running. Wait for its result.',
    async (): Promise<McpTestResult> => {
      if (databaseRefOf(server) !== null) return testDatabaseEntry(server, countSchemaTokens);
      const connected = await connectServer(server);
      if (!connected.ok) return { ok: false, tools: [], error: connected.error };
      const { tools } = connected.connection;
      const schemaTokens = await measuredSchemaTokens(
        server,
        connected.connection,
        countSchemaTokens,
      );
      await connected.connection.close();
      return {
        ok: true,
        tools: tools.map(({ name, description }) => ({ name, description: description ?? '' })),
        ...(schemaTokens === null ? {} : { schemaTokens }),
      };
    },
  );
  const [stored] = await McpServer.update(
    { testedAt: new Date(), testResult: result },
    {
      where: {
        id,
        userId,
        url: server.url,
        sshServerId: server.sshServerId,
        bastionServerId: server.bastionServerId,
        secretId: server.secretId,
        oauthSecretId: server.oauthSecretId,
        oauthClientId: server.oauthClientId,
      },
    },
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
