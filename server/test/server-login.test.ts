import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as v from 'valibot';
import {
  ServerHostKeyConfirmViewSchema,
  ServerKeySetViewSchema,
  ServerViewSchema,
} from '../../shared/validation/Server';
import type { ServerConnection } from '../../shared/validation/Server';
import { fingerprintOf } from '../modules/hostAccess/keyFingerprint';
import { setEnv } from './envVars';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { loadSshdFixtures } from './sshdFixtures';
import type { SshdFixtures } from './sshdFixtures';

/*
 * "Set key" also connects (PUT /servers/:id/key) and "Confirm and connect"
 * (POST /servers/:id/host-key/confirm): through the real HTTP layer, a real database, the real
 * connector and a real sshd (sshdFixtures.ts). High tier (untrusted input, a login on the user's
 * server, data the server stores about it): what each answer holds, what is stored, and that a failed
 * login never undoes the saved key. Where the sshd cannot be root, the uid the server reports is
 * replaced after the real login (rootAnswer).
 */

const api = '/api/v1';

let h: Harness;
let fixtures: SshdFixtures;
let restoreEnv = (): void => undefined;
// the hub admin: the only user the address policy lets reach the loopback sshd
let admin = 0;
// a user who is not: the address policy blocks the loopback address for them
let ordinary = 0;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.newUser();
  ordinary = await h.newUser();
  restoreEnv = setEnv({ HUB_ADMIN_USER_ID: String(admin), HUB_SELF_ADDRESSES: '' });
});

// its own hook, so the sshd's start has a time of its own
beforeAll(async () => {
  fixtures = await loadSshdFixtures();
});

afterAll(async () => {
  restoreEnv();
  const { closeAllServerConnections } = await import('../modules/hostAccess/serverConnector');
  await closeAllServerConnections();
  await h.stop();
});

interface Setup {
  user?: number;
  // true: pinned and confirmed (the sshd's key); 'other': pinned to a key that is not the sshd's
  hostKey?: boolean | 'other';
  port?: number;
  sshEnabled?: boolean;
}

const failureOf = (response: { status: number; json: unknown }): string =>
  `${response.status} ${JSON.stringify(response.json)}`;

// A server of the user's at the sshd, its host key pinned as asked, with no key yet.
const addServer = async (setup: Setup = {}): Promise<{ user: number; id: number }> => {
  const user = setup.user ?? admin;
  const made = await h.api(user, 'POST', `${api}/servers`, {
    name: `box ${crypto.randomUUID()}`,
    host: fixtures.target().address,
    port: setup.port ?? fixtures.target().port,
    sshUser: fixtures.users.admin,
  });
  expect(made.status, failureOf(made)).toBe(201);
  const { id } = v.parse(ServerViewSchema, made.json);
  const pin = setup.hostKey ?? true;
  if (pin !== false) {
    const { default: Server } = await import('../database/models/Server');
    await Server.update(
      {
        hostKey: pin === 'other' ? fixtures.otherHostKey : fixtures.hostKey,
        hostKeyConfirmedAt: new Date(),
      },
      { where: { id } },
    );
  }
  const switched = await h.api(user, 'PATCH', `${api}/server-settings`, {
    sshEnabled: setup.sshEnabled ?? true,
  });
  expect(switched.status, failureOf(switched)).toBe(200);
  return { user, id };
};

const setKey = async (
  server: { user: number; id: number },
  privateKey: string = fixtures.keys.admin,
): Promise<v.InferOutput<typeof ServerKeySetViewSchema>> => {
  const response = await h.api(server.user, 'PUT', `${api}/servers/${server.id}/key`, {
    privateKey,
  });
  expect(response.status, failureOf(response)).toBe(200);
  return v.parse(ServerKeySetViewSchema, response.json);
};

const stored = async (server: { user: number; id: number }) =>
  v.parse(ServerViewSchema, (await h.api(server.user, 'GET', `${api}/servers/${server.id}`)).json);

// The uid the sshd's admin account logs in as: the sshd's own, not the test process's (the compose
// sshd-test service's account has a uid of its own).
const adminUid = (): number => fixtures.adminUid;

// The real connector, with the output of `id -u` replaced by `uid` once the real login has run.
const rootAnswer = async (uid: string): Promise<{ restore: () => void }> => {
  const { serverConnector } = await import('../modules/hostAccess/serverConnector');
  const connector = serverConnector();
  const real = connector.run.bind(connector);
  const spy = spyOn(connector, 'run').mockImplementation(async (...args) => {
    const ran = await real(...args);
    return ran.ok ? { ok: true, value: { ...ran.value, stdout: `${uid}\n` } } : ran;
  });
  return { restore: () => spy.mockRestore() };
};

const LOGIN_TIMEOUT_MS = 20_000;
// the limit is set as the time left to a deadline, a few milliseconds under the whole
const isLoginLimit = (ms: number | undefined): boolean =>
  ms !== undefined && ms > LOGIN_TIMEOUT_MS - 1_000 && ms <= LOGIN_TIMEOUT_MS;
// ssh-keyscan asks once for each of the three key types the hub reads
const HOST_KEY_FETCH_CONNECTIONS = 3;

// A listener that passes its first `connections` connections on to the sshd at `target` and then
// stops listening, so every later connection is refused as it is by a server that went away.
const answeringOnly = (connections: number, target: number): { port: number } => {
  let accepted = 0;
  const listener = Bun.listen<{ onward: Promise<Awaited<ReturnType<typeof Bun.connect>>> }>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: (socket) => {
        accepted += 1;
        if (accepted === connections) void listener.stop(false);
        socket.data = {
          onward: Bun.connect({
            hostname: '127.0.0.1',
            port: target,
            socket: {
              data: (_onward, bytes) => {
                socket.write(bytes);
              },
              close: () => {
                socket.end();
              },
            },
          }),
        };
      },
      data: (socket, bytes) => {
        void socket.data.onward.then((onward) => onward.write(bytes));
      },
      close: (socket) => {
        void socket.data.onward.then((onward) => onward.end());
      },
    },
  });
  return { port: listener.port };
};

const failedWith = (connection: ServerConnection | null, kind: string): void => {
  expect(connection).toMatchObject({ ok: false, kind });
};

describe('Set key, with the host key confirmed,', () => {
  // High tier (data the server stores about the login). Bug caught: a set key that seals and stops
  // (loginUid never stored), a uid stored or answered as text, a connection through anything but the
  // pinned key and the admin's address policy, or an answer that omits the saved row.
  test('logs in once, stores the login uid and answers it with the full row', async () => {
    const server = await addServer();
    const answer = await setKey(server);
    expect(answer.connection).toEqual({ ok: true, uid: adminUid(), root: adminUid() === 0 });
    expect(answer.hostKeyOffer).toBeNull();
    expect(answer).toMatchObject({ hasKey: true, loginUid: adminUid() });
    expect(answer.loginUidCheckedAt).not.toBeNull();
    // the answer's row is the stored one
    const { connection: _connection, hostKeyOffer: _offer, ...row } = answer;
    expect(await stored(server)).toEqual({ ...row, updatedAt: expect.any(String) });
  });

  // High tier (advice, not a gate). Bug caught: a uid 0 login refused or left unstored as a
  // failure, or `root` true for any other uid.
  test('flags uid 0 as root advice and still connects and stores it', async () => {
    const server = await addServer();
    const answered = await rootAnswer('0');
    try {
      const answer = await setKey(server);
      expect(answer.connection).toEqual({ ok: true, uid: 0, root: true });
      expect(answer.loginUid).toBe(0);
    } finally {
      answered.restore();
    }
    // the uid is read on every login: the next one finds the real, non-root uid again
    const again = await setKey(server);
    expect(again.connection).toMatchObject({ ok: true, root: adminUid() === 0 });
    expect(again.loginUid).toBe(adminUid());
  });
});

describe('Set key, with no host key confirmed,', () => {
  // High tier (the confirm is the only check against a man in the middle). Bug caught: a set key
  // that connects (or pins) before the person has seen the fingerprint, an offer whose fingerprint is
  // not the server's, a confirm that pins a key the person did not see, or one that pins and does
  // not log in.
  test('offers the fetched host key, then Confirm and connect pins it, logs in and stores the uid', async () => {
    const server = await addServer({ hostKey: false });
    const offered = await setKey(server);
    const [type, base64] = fixtures.hostKey.split(' ');
    expect(offered.hostKeyOffer).toEqual({
      fingerprint: fingerprintOf(Buffer.from(base64 ?? '', 'base64')),
      keyType: type ?? '',
    });
    expect(offered.connection).toBeNull();
    // nothing pinned, nothing connected to, the key saved
    expect(offered).toMatchObject({
      hasKey: true,
      hostKey: null,
      hostKeyConfirmedAt: null,
      loginUid: null,
    });

    const base = `${api}/servers/${server.id}/host-key/confirm`;
    const wrong = await h.api(server.user, 'POST', base, {
      fingerprint: `SHA256:${'A'.repeat(43)}`,
    });
    expect(wrong.status).toBe(409);
    expect(await stored(server)).toMatchObject({ hostKey: null, loginUid: null });

    const confirmed = await h.api(server.user, 'POST', base, {
      fingerprint: offered.hostKeyOffer?.fingerprint,
    });
    expect(confirmed.status, failureOf(confirmed)).toBe(200);
    const answer = v.parse(ServerHostKeyConfirmViewSchema, confirmed.json);
    expect(answer.connection).toEqual({ ok: true, uid: adminUid(), root: adminUid() === 0 });
    expect(answer).toMatchObject({ hostKey: fixtures.hostKey, loginUid: adminUid() });
    expect(answer.hostKeyConfirmedAt).not.toBeNull();
    expect(await stored(server)).toMatchObject({ hostKey: fixtures.hostKey, loginUid: adminUid() });
  });

  // High tier. Bug caught: a failed host-key fetch that undoes the key or answers an error that
  // hides the saved key; a fetch that skips the address policy.
  const unfetchable: Array<[string, () => Setup, string, string]> = [
    [
      'nothing listens at the address',
      () => ({ port: 1, hostKey: false }),
      'unreachable',
      'offered no host key',
    ],
    [
      'the address policy blocks it',
      () => ({ user: ordinary, hostKey: false }),
      'blockedAddress',
      'may not connect to',
    ],
  ];
  for (const [name, setup, kind, words] of unfetchable) {
    test(`names the failure and keeps the key when ${name}`, async () => {
      const server = await addServer(setup());
      const answer = await setKey(server);
      failedWith(answer.connection, kind);
      expect(answer.connection).toMatchObject({ message: expect.stringContaining(words) });
      expect(answer.hostKeyOffer).toBeNull();
      expect(answer.hasKey).toBe(true);
      expect(await stored(server)).toMatchObject({ hasKey: true, hostKey: null });
    });
  }
});

describe('A login that fails', () => {
  // High tier (a failed connection must not lose the person's key). Bug caught: a refusal that
  // throws (no key kept, a 502 the dialog cannot read), that is not named, or that rolls the sealed
  // key back; a stranger's key that logs in.
  test('is named refused and keeps the saved key', async () => {
    const server = await addServer();
    const answer = await setKey(server, fixtures.keys.stranger);
    failedWith(answer.connection, 'refused');
    expect(answer.connection).toMatchObject({
      message: expect.stringContaining('Permission denied'),
    });
    expect(answer).toMatchObject({ hasKey: true, loginUid: null, loginUidCheckedAt: null });
    expect((await stored(server)).keyFingerprint).toBe(answer.keyFingerprint);
    // the right key then connects: the failed one left nothing in the way
    expect((await setKey(server)).connection).toMatchObject({ ok: true });
  });

  // High tier. Bug caught: a login that lands in a forced command (the observe key) and is taken
  // for a uid, or a uid read from output that is not a number.
  test('is named refused when the server does not run `id -u`, and stores no uid', async () => {
    const server = await addServer();
    const answer = await setKey(server, fixtures.keys.observe);
    failedWith(answer.connection, 'refused');
    expect(answer.loginUid).toBeNull();
  });

  // High tier (the pin is what the person trusted). Bug caught: a login that goes on with a
  // different host key from the pinned one, or one that leaves the pin confirmed after the change.
  test('is named hostKeyChanged when the server presents another key, and withdraws the confirmation', async () => {
    const server = await addServer({ hostKey: 'other' });
    const answer = await setKey(server);
    failedWith(answer.connection, 'hostKeyChanged');
    expect(answer.hasKey).toBe(true);
    const after = await stored(server);
    expect(after.hostKeyConfirmedAt).toBeNull();
    expect(after.hostKeyChangedAt).not.toBeNull();
    expect(after.loginUid).toBeNull();
  });

  // High tier (the address policy applies as for the tool). Bug caught: a login that skips the
  // policy (the loopback address reached by an ordinary user), or an answer that shows the blocked
  // address to a user who is not the admin.
  test('is named blockedAddress for a user the policy keeps from the address, and keeps the key', async () => {
    const server = await addServer({ user: ordinary });
    const answer = await setKey(server);
    failedWith(answer.connection, 'blockedAddress');
    expect(JSON.stringify(answer.connection)).not.toContain('127.0.0.1');
    expect(answer.hasKey).toBe(true);
  });

  // High tier. Bug caught: an unreachable server reported as a refusal (or thrown), a Confirm and
  // connect that undoes the pin, or drops the key, when its login fails.
  test('is named unreachable, and a failed Confirm and connect keeps the pin', async () => {
    // the sshd answers the host key fetch and then stops accepting connections, so the login after
    // the pin finds nothing listening
    const fingerprint = fingerprintOf(Buffer.from(fixtures.hostKey.split(' ')[1] ?? '', 'base64'));
    const server = await addServer({ hostKey: false });
    await setKey(server);
    const answering = answeringOnly(HOST_KEY_FETCH_CONNECTIONS, fixtures.target().port);
    const { default: Server } = await import('../database/models/Server');
    await Server.update({ port: answering.port }, { where: { id: server.id } });
    const confirmed = await h.api(
      server.user,
      'POST',
      `${api}/servers/${server.id}/host-key/confirm`,
      { fingerprint },
    );
    expect(confirmed.status, failureOf(confirmed)).toBe(200);
    const answer = v.parse(ServerHostKeyConfirmViewSchema, confirmed.json);
    failedWith(answer.connection, 'unreachable');
    expect(answer).toMatchObject({ hostKey: fixtures.hostKey, hasKey: true, loginUid: null });
    expect(answer.hostKeyConfirmedAt).not.toBeNull();
    expect(await stored(server)).toMatchObject({ hostKey: fixtures.hostKey, loginUid: null });
  });

  // High tier. Bug caught: a timeout of the login that is thrown or named another way; and a
  // switched-off SSH that fails the whole key save (the key must stay, the reason be shown).
  test('is named timeout, and a switched-off SSH is named notConfigured, each keeping the key', async () => {
    // a server that accepts the connection and never speaks; the login's own 20 seconds run out at
    // once instead of being waited for
    const silent = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { open: () => undefined, data: () => undefined },
    });
    const server = await addServer({ port: silent.port });
    const realSetTimeout = globalThis.setTimeout;
    const quickLogin = spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      ms?: number,
    ) => realSetTimeout(handler, isLoginLimit(ms) ? 0 : ms)) as unknown as typeof setTimeout);
    try {
      const answer = await setKey(server);
      failedWith(answer.connection, 'timeout');
      expect(answer.hasKey).toBe(true);
    } finally {
      quickLogin.mockRestore();
      void silent.stop(true);
    }
    const off = await addServer({ sshEnabled: false });
    const answer = await setKey(off);
    failedWith(answer.connection, 'notConfigured');
    expect(answer.connection).toMatchObject({
      message: expect.stringContaining('SSH is switched off'),
    });
    expect(answer.hasKey).toBe(true);
  });
});

describe('Input and ownership', () => {
  // High tier (untrusted input, authorization). Bug caught: an unreadable key that is sealed or
  // connected with before it is refused, another user's server reached through either route.
  test('an unreadable key is refused before anything is saved or connected, and another user is refused', async () => {
    const server = await addServer();
    const bad = await h.api(server.user, 'PUT', `${api}/servers/${server.id}/key`, {
      privateKey: 'not a key',
    });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('keyUnreadable');
    expect(await stored(server)).toMatchObject({ hasKey: false, loginUid: null });
    expect(
      (
        await h.api(ordinary, 'PUT', `${api}/servers/${server.id}/key`, {
          privateKey: fixtures.keys.admin,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await h.api(ordinary, 'POST', `${api}/servers/${server.id}/host-key/confirm`, {
          fingerprint: `SHA256:${'A'.repeat(43)}`,
        })
      ).status,
    ).toBe(404);
  });
});
