import type {
  HostKeyFetchView,
  ServerConnection,
  ServerConnectionFailureKind,
  ServerHostKeyConfirmView,
  ServerKeySetView,
  ServerView,
} from '../../../shared/validation/Server';
import Server from '../../database/models/Server';
import { vetServerAddress } from './serverAddress';
import { serverConnector } from './serverConnector';
import { confirmHostKey, fetchHostKey, markHostKeyChanged } from './serverHostKey';
import {
  guardedWrite,
  ownServerOrThrow,
  publishServer,
  setServerKey,
  usableTarget,
  viewOf,
} from './servers';
import { ServersError } from './serversErrors';
import type { ServerTarget, TransportError } from './transport';

/*
 * "Set key" and "Confirm and connect" (shared/validation/Server.ts has the answers): after the key is
 * sealed, or the host key pinned, the hub logs in once as the ssh tool would and runs `id -u`, so
 * the person sees at once whether the server takes the key, and as which user. The login goes
 * through the hub's one connector, under the address policy (hub admin exempt, as for the tool) and
 * the pinned host key; nothing here connects to an unconfirmed host. A failed login is an answer
 * (`connection`), never an error and never an undo: the key and the pin stay saved. The connection
 * is left open, as the tool leaves it, because closing it could cut a command the tool is running
 * on the same server.
 */

const LOGIN_TIMEOUT_MS = 20_000;
const SMALL_OUTPUT_BYTES = 4_096;
const ROOT_UID = 0;
const UID_OUTPUT = /^\d{1,10}$/;

// The ServersError codes of a host-key fetch that stand for a failed connection.
const fetchFailureKinds: ReadonlyArray<ServerConnectionFailureKind> = [
  'blockedAddress',
  'unreachable',
  'refused',
  'timeout',
  'notConfigured',
];

const failure = (kind: ServerConnectionFailureKind, message: string): ServerConnection => ({
  ok: false,
  kind,
  message,
});

// What a failed login says, in words safe to show its user (the detail is ssh's own message, as the
// host-key fetch shows it).
const failureOf = (error: TransportError): ServerConnection => {
  if (error.kind === 'hostKeyChanged') {
    return failure(
      'hostKeyChanged',
      `The server presented a different host key (${error.fingerprint}) from the one you confirmed, so the connection was refused. Confirm its host key again`,
    );
  }
  if (error.kind === 'timeout') return failure('timeout', 'The server did not answer in time');
  if (error.kind === 'cancelled') {
    return failure('unreachable', 'The connection was stopped before it finished');
  }
  if (error.kind === 'blockedAddress') {
    return failure('blockedAddress', 'The address of this server is blocked');
  }
  if (error.kind === 'notConfigured') return failure('notConfigured', error.detail);
  if (error.kind === 'refused') {
    return failure('refused', `The server refused the login: ${error.detail}`);
  }
  if (error.kind === 'unreachable') {
    return failure('unreachable', `The server could not be reached: ${error.detail}`);
  }
  return failure('refused', 'The server needs a login first');
};

// Stores the uid the login found, only while the server still has the login target it was found for
// (an edit meanwhile clears it, and must not be undone). One conditional UPDATE. Answers whether it
// was stored.
const storeLoginUid = async (server: Server, uid: number): Promise<boolean> => {
  const [stored] = await guardedWrite(async () =>
    Server.update(
      { loginUid: uid, loginUidCheckedAt: new Date() },
      {
        where: {
          id: server.id,
          userId: server.userId,
          host: server.host,
          port: server.port,
          sshUser: server.sshUser,
        },
      },
    ),
  );
  return stored > 0;
};

// The login target of a server that may be logged in to, or the failure that says why not.
const loginTargetOrFailure = async (
  userId: number,
  server: Server,
): Promise<{ target: ServerTarget } | { failure: ServerConnection }> => {
  try {
    const target = await usableTarget(userId, server.id);
    if (target.hostKey !== null) return { target };
    return {
      failure: failure(
        'notConfigured',
        `The host key of server "${server.name}" is not confirmed yet. Confirm it first`,
      ),
    };
  } catch (error) {
    if (error instanceof ServersError && error.code !== 'serverNotFound') {
      return { failure: failure('notConfigured', error.message) };
    }
    throw error;
  }
};

/*
 * One login to the server as the ssh tool makes it, running `id -u`, and the uid stored. Answers
 * what happened; throws only for a server that is not the user's (serverNotFound) and for a database
 * error. A different host key marks the server's host key changed, as the tool does.
 */
const loginAndReadUid = async (
  userId: number,
  serverId: number,
  signal: AbortSignal,
): Promise<ServerConnection> => {
  const server = await ownServerOrThrow(userId, serverId);
  const vetted = await vetServerAddress(userId, server.name, server.host);
  if (!vetted.ok) return failure(vetted.kind, vetted.message);
  const usable = await loginTargetOrFailure(userId, server);
  if ('failure' in usable) return usable.failure;
  const { target } = usable;
  const ran = await serverConnector().run(
    { ...target, address: vetted.address },
    { argv: ['id', '-u'] },
    { timeoutMs: LOGIN_TIMEOUT_MS, maxBytes: SMALL_OUTPUT_BYTES, signal },
  );
  if (!ran.ok) {
    if (ran.error.kind === 'hostKeyChanged') await markHostKeyChanged(userId, serverId);
    return failureOf(ran.error);
  }
  const { exitCode, stdout, truncated } = ran.value;
  const uidText = stdout.trim();
  if (exitCode !== 0 || truncated || !UID_OUTPUT.test(uidText)) {
    return failure(
      'refused',
      'The login worked, but the server did not run `id -u` and answer a user id (a forced command or a restricted shell?)',
    );
  }
  const uid = Number(uidText);
  const stored = await storeLoginUid(server, uid);
  if (!stored) {
    return failure(
      'notConfigured',
      `Server "${server.name}" was edited while the login ran, so its result was dropped. Try again`,
    );
  }
  return { ok: true, uid, root: uid === ROOT_UID };
};

// The server as every answer shows it, read after the login (it may have stored the uid or marked
// the host key changed), and pushed so the owner's other clients see it too.
const settledView = async (userId: number, serverId: number): Promise<ServerView> => {
  const view = viewOf(await ownServerOrThrow(userId, serverId));
  publishServer(userId, view);
  return view;
};

// The host key the server presents now, or the failure of fetching it (a fetch that failed is an
// answer here, as a failed login is).
const offerOrFailure = async (
  userId: number,
  serverId: number,
  signal: AbortSignal,
): Promise<{ offer: HostKeyFetchView } | { failure: ServerConnection }> => {
  try {
    return { offer: await fetchHostKey(userId, serverId, signal) };
  } catch (error) {
    if (!(error instanceof ServersError)) throw error;
    const kind = fetchFailureKinds.find((candidate) => candidate === error.code);
    if (kind === undefined) throw error;
    return { failure: failure(kind, error.message) };
  }
};

/*
 * PUT /servers/:id/key. The key is sealed first (servers.ts setServerKey) and stays whatever
 * follows. With the host key confirmed: one login (`connection`). Without: the host key the server
 * presents now (`hostKeyOffer`), fetched through the address policy and pinned nowhere; a failed
 * fetch is the `connection` failure instead. Bad input and a bad key are refused before anything is
 * sealed or connected.
 */
export const setKeyAndConnect = async (
  userId: number,
  serverId: number,
  input: unknown,
  signal: AbortSignal,
): Promise<ServerKeySetView> => {
  const sealed = await setServerKey(userId, serverId, input);
  if (sealed.hostKeyConfirmedAt !== null) {
    const connection = await loginAndReadUid(userId, serverId, signal);
    return { ...(await settledView(userId, serverId)), connection, hostKeyOffer: null };
  }
  const offered = await offerOrFailure(userId, serverId, signal);
  if ('failure' in offered) {
    return { ...sealed, connection: offered.failure, hostKeyOffer: null };
  }
  return { ...sealed, connection: null, hostKeyOffer: offered.offer };
};

/*
 * POST /servers/:id/host-key/confirm. Pins the key whose fingerprint the person saw
 * (serverHostKey.ts confirmHostKey, which refuses a mismatch and changes nothing), then one login.
 * The pin stays whatever the login says.
 */
export const confirmAndConnect = async (
  userId: number,
  serverId: number,
  input: unknown,
  signal: AbortSignal,
): Promise<ServerHostKeyConfirmView> => {
  await confirmHostKey(userId, serverId, input, signal);
  const connection = await loginAndReadUid(userId, serverId, signal);
  return { ...(await settledView(userId, serverId)), connection };
};
