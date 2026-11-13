import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { HostKeyConfirmSchema } from '../../../shared/validation/Server';
import type { HostKeyFetchView, ServerView } from '../../../shared/validation/Server';
import * as v from 'valibot';
import { scanHostKey } from './hostKeyScan';
import type { ScannedHostKey } from './hostKeyScan';
import { vetServerAddress } from './serverAddress';
import { closeServerConnections } from './serverConnector';
import { guardedWrite, lockServer, ownServerOrThrow, publishServer, viewOf } from './servers';
import { ServersError } from './serversErrors';
import type { TransportError } from './transport';

/*
 * A server's host key (shared/validation/Server.ts has the routes): fetched through the address
 * policy, confirmed by the person who compares its fingerprint, and marked changed when a connection
 * finds a different one. Fetching pins nothing. Confirming fetches again and pins only the key whose
 * fingerprint the person saw, so a key swapped in between is not pinned. Errors are ServersErrors,
 * written to be shown.
 */

const upstream = (error: TransportError): ServersError => {
  if (error.kind === 'timeout' || error.kind === 'cancelled') {
    return new ServersError('The server did not answer in time', 'timeout', 'timeout');
  }
  if (error.kind === 'notConfigured') {
    return new ServersError(error.detail, 'conflict', 'notConfigured');
  }
  if (error.kind === 'refused') {
    return new ServersError(`The server refused: ${error.detail}`, 'upstream', 'refused');
  }
  if (error.kind === 'blockedAddress') {
    return new ServersError('The address of this server is blocked', 'invalid', 'blockedAddress');
  }
  // unreachable, and the kinds a host-key scan never produces (a changed key, a login)
  return new ServersError(
    error.kind === 'unreachable' ? error.detail : 'The server could not be reached',
    'upstream',
    'unreachable',
  );
};

// The key the server presents now, scanned at the address the policy allows; also what it was
// scanned for, so a confirm can tell the server was edited meanwhile.
const scanServer = async (
  userId: number,
  serverId: number,
  signal: AbortSignal,
): Promise<{ scanned: ScannedHostKey; host: string; port: number }> => {
  const server = await ownServerOrThrow(userId, serverId);
  const vetted = await vetServerAddress(userId, server.name, server.host);
  if (!vetted.ok) {
    throw new ServersError(
      vetted.message,
      vetted.kind === 'blockedAddress' ? 'invalid' : 'upstream',
      vetted.kind,
    );
  }
  const scanned = await scanHostKey(vetted.address, server.port, signal);
  if (!scanned.ok) throw upstream(scanned.error);
  return { scanned: scanned.value, host: server.host, port: server.port };
};

// POST /servers/:id/host-key/fetch. Changes nothing.
export const fetchHostKey = async (
  userId: number,
  serverId: number,
  signal: AbortSignal,
): Promise<HostKeyFetchView> => {
  const { scanned } = await scanServer(userId, serverId, signal);
  return { fingerprint: scanned.fingerprint, keyType: scanned.keyType };
};

// POST /servers/:id/host-key/confirm.
export const confirmHostKey = async (
  userId: number,
  serverId: number,
  input: unknown,
  signal: AbortSignal,
): Promise<ServerView> => {
  const { fingerprint } = v.parse(HostKeyConfirmSchema, input);
  const { scanned, host, port } = await scanServer(userId, serverId, signal);
  const mismatch = (): ServersError =>
    new ServersError(
      'The server now presents a different host key from the one you confirmed. Fetch it again.',
      'conflict',
      'hostKeyMismatch',
    );
  if (scanned.fingerprint !== fingerprint) throw mismatch();
  const updated = await guardedWrite(async () =>
    sequelize.transaction(async (transaction) => {
      const server = await lockServer(userId, serverId, transaction);
      // edited since the scan: the key belongs to the old address
      if (server.host !== host || server.port !== port) throw mismatch();
      return server.update(
        { hostKey: scanned.line, hostKeyConfirmedAt: new Date(), hostKeyChangedAt: null },
        { transaction },
      );
    }),
  );
  await closeServerConnections(userId, serverId);
  const view = viewOf(updated);
  publishServer(userId, view);
  return view;
};

/*
 * A connection found a different key from the pinned one: the confirmation is withdrawn (the old
 * pin stays, for the person to compare) and the change is marked, until a confirm. One conditional
 * UPDATE, so a server already unconfirmed, or edited meanwhile (no pin), is left as it is.
 * Never throws past the caller: a database error is logged, since the connection is refused anyway.
 */
export const markHostKeyChanged = async (userId: number, serverId: number): Promise<void> => {
  try {
    const [changed] = await sequelize.query<{ id: string }>(
      `UPDATE "servers" SET "hostKeyConfirmedAt" = NULL, "hostKeyChangedAt" = now(), "updatedAt" = now()
        WHERE "id" = $1 AND "userId" = $2 AND "hostKeyConfirmedAt" IS NOT NULL
        RETURNING "id"`,
      { bind: [serverId, userId], type: QueryTypes.SELECT },
    );
    if (changed === undefined) return;
    await closeServerConnections(userId, serverId);
    publishServer(userId, viewOf(await ownServerOrThrow(userId, serverId)));
  } catch (error) {
    console.error('Marking a changed host key failed', error);
  }
};
