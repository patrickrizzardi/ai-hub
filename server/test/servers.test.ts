import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import * as v from 'valibot';
import { ErrorResponseSchema } from '../../shared/validation/ErrorResponse';
import { SecretEventPageSchema } from '../../shared/validation/Secret';
import { ServerViewSchema, SshSettingsViewSchema } from '../../shared/validation/Server';
import type { ServersErrorCode } from '../../shared/validation/Server';
import { startHarness } from './harness';
import type { ApiResponse, Harness } from './harness';

/*
 * The servers routes (transport/http/servers.ts, modules/hostAccess/) through the real HTTP layer
 * and a real database. High tier (secrets, authorization, untrusted input): the key's write-only
 * rule, the cross-user rule, the validation errors and the gate in front of targetOf each get their
 * edges. Run with the compose stack up: see harness.ts.
 */

let harness: Harness;
let servers: typeof import('../modules/hostAccess/servers');
let store: typeof import('../modules/secrets/store');
const api = '/api/v1';

beforeAll(async () => {
  harness = await startHarness();
  servers = await import('../modules/hostAccess/servers');
  store = await import('../modules/secrets/store');
});

afterAll(async () => {
  await harness.stop();
});

const view = (response: ApiResponse): v.InferOutput<typeof ServerViewSchema> =>
  v.parse(ServerViewSchema, response.json);

const failure = (response: ApiResponse): v.InferOutput<typeof ErrorResponseSchema> =>
  v.parse(ErrorResponseSchema, response.json);

const newKey = (): string =>
  generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

// A piece of the key's base64 body that no other text would hold.
const markerOf = (key: string): string => key.split('\n')[1] ?? '';

const addServer = async (
  user: number,
  fields: Record<string, unknown> = {},
): Promise<v.InferOutput<typeof ServerViewSchema>> => {
  const created = await harness.api(user, 'POST', `${api}/servers`, {
    name: `box ${crypto.randomUUID()}`,
    host: 'build.example.com',
    sshUser: 'deploy',
    ...fields,
  });
  expect(created.status).toBe(201);
  return view(created);
};

const switchSsh = async (user: number, sshEnabled: boolean): Promise<void> => {
  expect((await harness.api(user, 'PATCH', `${api}/server-settings`, { sshEnabled })).status).toBe(
    200,
  );
};

describe('a server', () => {
  // Medium tier. Bug caught: a write that does not answer the full row (the client would need a
  // refetch), a default that is not applied, or an edit that keeps a host key confirmed for the old
  // address.
  test('is created, read, listed, edited and deleted, each write answering the full row', async () => {
    const user = await harness.newUser();
    const created = view(
      await harness.api(user, 'POST', `${api}/servers`, {
        name: 'Build box',
        host: 'Build.Example.com',
        sshUser: 'deploy',
      }),
    );
    expect(created).toMatchObject({
      name: 'Build box',
      host: 'build.example.com',
      port: 22,
      sshUser: 'deploy',
      hasKey: false,
      keyFingerprint: null,
      hostKey: null,
      riskAcknowledgedAt: null,
      loginUid: null,
    });
    expect(view(await harness.api(user, 'GET', `${api}/servers/${created.id}`))).toEqual(created);
    expect(
      v.parse(v.array(ServerViewSchema), (await harness.api(user, 'GET', `${api}/servers`)).json),
    ).toEqual([created]);

    // a confirmed host key and a login uid, as the host-key confirm and the test connection leave them
    const { default: Server } = await import('../database/models/Server');
    await Server.update(
      {
        hostKey: 'ssh-ed25519 AAAA',
        hostKeyConfirmedAt: new Date(),
        loginUid: 1000,
        loginUidCheckedAt: new Date(),
      },
      { where: { id: created.id } },
    );
    const renamed = view(
      await harness.api(user, 'PATCH', `${api}/servers/${created.id}`, {
        name: 'Renamed',
        riskAcknowledged: true,
      }),
    );
    expect(renamed).toMatchObject({ name: 'Renamed', hostKey: 'ssh-ed25519 AAAA', loginUid: 1000 });
    const acknowledgedAt = renamed.riskAcknowledgedAt;
    expect(acknowledgedAt).not.toBeNull();
    const moved = view(
      await harness.api(user, 'PATCH', `${api}/servers/${created.id}`, {
        port: 2222,
        riskAcknowledged: true,
      }),
    );
    expect(moved).toMatchObject({
      port: 2222,
      hostKey: null,
      hostKeyConfirmedAt: null,
      loginUid: null,
    });
    expect(moved.riskAcknowledgedAt).toBe(acknowledgedAt);
    expect(
      view(
        await harness.api(user, 'PATCH', `${api}/servers/${created.id}`, {
          riskAcknowledged: false,
        }),
      ).riskAcknowledgedAt,
    ).toBeNull();

    expect((await harness.api(user, 'DELETE', `${api}/servers/${created.id}`)).status).toBe(204);
    expect((await harness.api(user, 'GET', `${api}/servers/${created.id}`)).status).toBe(404);
  });

  // High tier (a changed login target must be confirmed again). Bug caught: an edit of the host or
  // the SSH user (not only the port) that keeps the host key confirmed, and the login uid tested,
  // for the old target; or an edit that changes nothing wiping them.
  test.each([
    ['host', { host: 'other.example.com' }, true],
    ['sshUser', { sshUser: 'ops' }, true],
    ['port', { port: 2222 }, true],
    [
      'the same host, port and user',
      { host: 'build.example.com', port: 22, sshUser: 'deploy' },
      false,
    ],
    ['the name only', { name: 'Renamed' }, false],
  ] as const)('an edit of %s settles its confirmed host key', async (_, change, clears) => {
    const user = await harness.newUser();
    const server = await addServer(user);
    const { default: Server } = await import('../database/models/Server');
    await Server.update(
      {
        hostKey: 'ssh-ed25519 AAAA',
        hostKeyConfirmedAt: new Date(),
        loginUid: 1000,
        loginUidCheckedAt: new Date(),
      },
      { where: { id: server.id } },
    );
    const edited = view(await harness.api(user, 'PATCH', `${api}/servers/${server.id}`, change));
    expect([
      edited.hostKey,
      edited.hostKeyConfirmedAt === null,
      edited.loginUid,
      edited.loginUidCheckedAt === null,
    ]).toEqual(clears ? [null, true, null, true] : ['ssh-ed25519 AAAA', false, 1000, false]);
  });

  // High tier (untrusted input), edges at the boundary. Bug caught: a value ssh would read as an
  // option or another address saved, an error that names no field, a second server of one name.
  test('refuses a bad host, port, user or name by field, and a taken name', async () => {
    const user = await harness.newUser();
    const first = await addServer(user, { name: 'Taken' });
    const base = { name: 'Fresh', host: 'build.example.com', sshUser: 'deploy' };
    const tries: Array<[Record<string, unknown>, string]> = [
      [{ host: '-oProxyCommand=sh' }, 'host'],
      [{ host: '127.1' }, 'host'],
      [{ host: 'a b' }, 'host'],
      [{ port: 0 }, 'port'],
      [{ port: 65_536 }, 'port'],
      [{ sshUser: '-oProxyCommand=sh' }, 'sshUser'],
      [{ sshUser: 'Root' }, 'sshUser'],
      [{ name: '' }, 'name'],
    ];
    for (const [change, path] of tries) {
      const response = await harness.api(user, 'POST', `${api}/servers`, { ...base, ...change });
      expect([response.status, failure(response).issues?.map((issue) => issue.path)]).toEqual([
        400,
        [path],
      ]);
      const edit = await harness.api(user, 'PATCH', `${api}/servers/${first.id}`, change);
      expect([edit.status, failure(edit).issues?.map((issue) => issue.path)]).toEqual([
        400,
        [path],
      ]);
    }
    const taken = await harness.api(user, 'POST', `${api}/servers`, { ...base, name: 'Taken' });
    expect([taken.status, failure(taken).code]).toEqual([409, 'nameTaken']);
    const other = await addServer(user);
    const clash = await harness.api(user, 'PATCH', `${api}/servers/${other.id}`, { name: 'Taken' });
    expect([clash.status, failure(clash).code]).toEqual([409, 'nameTaken']);
    expect((await harness.api(user, 'POST', `${api}/servers`, { ...base, extra: 1 })).status).toBe(
      400,
    );
    // the same name is free for another user
    const stranger = await harness.newUser();
    expect(
      (await harness.api(stranger, 'POST', `${api}/servers`, { ...base, name: 'Taken' })).status,
    ).toBe(201);
  });
});

describe('the per-user cap', () => {
  // High tier (a limit that must hold under concurrency). Bug caught: a count-then-insert race that
  // lets simultaneous creates pass the cap together; the cap counted across users, or never freed.
  test('holds at 100 servers under concurrent creates, per user, and frees on delete', async () => {
    const user = await harness.newUser();
    const other = await harness.newUser();
    const { default: Server } = await import('../database/models/Server');
    const { MAX_SERVERS_PER_USER } = await import('../../shared/validation/Server');
    await Server.bulkCreate(
      Array.from({ length: MAX_SERVERS_PER_USER - 2 }, (_, index) => ({
        userId: user,
        name: `seed ${index}`,
        host: 'build.example.com',
        port: 22,
        sshUser: 'deploy',
      })),
    );
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        harness.api(user, 'POST', `${api}/servers`, {
          name: `race ${index}`,
          host: 'build.example.com',
          sshUser: 'deploy',
        }),
      ),
    );
    const created = results.filter(({ status }) => status === 201);
    expect(created).toHaveLength(2);
    expect(
      results.filter(({ status }) => status === 409).map((response) => failure(response).code),
    ).toEqual(Array(4).fill('tooManyServers'));
    expect(await Server.count({ where: { userId: user } })).toBe(MAX_SERVERS_PER_USER);
    // another user's servers are not counted, and a delete frees a place
    await addServer(other);
    const [first] = created;
    expect(
      (await harness.api(user, 'DELETE', `${api}/servers/${view(first as ApiResponse).id}`)).status,
    ).toBe(204);
    await addServer(user);
    expect(await Server.count({ where: { userId: user } })).toBe(MAX_SERVERS_PER_USER);
  });
});

describe("another user's servers", () => {
  // High tier (authz), one negative per resource type. Bug caught: user B reading, changing,
  // deleting, setting or clearing the key of, or listing user A's server, or a secret of A's key
  // reached through the secrets routes.
  test('are invisible and untouchable, the key included', async () => {
    const owner = await harness.newUser();
    const stranger = await harness.newUser();
    const server = await addServer(owner);
    const keyed = view(
      await harness.api(owner, 'PUT', `${api}/servers/${server.id}/key`, { privateKey: newKey() }),
    );
    const { default: Secret } = await import('../database/models/Secret');
    const secretId = (await Secret.findOne({ where: { userId: owner, kind: 'server' } }))?.id ?? 0;
    expect(secretId).toBeGreaterThan(0);

    const path = `${api}/servers/${server.id}`;
    const tries = [
      await harness.api(stranger, 'GET', path),
      await harness.api(stranger, 'PATCH', path, { name: 'Stolen' }),
      await harness.api(stranger, 'DELETE', path),
      await harness.api(stranger, 'PUT', `${path}/key`, { privateKey: newKey() }),
      await harness.api(stranger, 'DELETE', `${path}/key`),
      await harness.api(stranger, 'PATCH', `${api}/secrets/${secretId}`, { value: 'stolen' }),
      await harness.api(stranger, 'DELETE', `${api}/secrets/${secretId}`),
    ];
    expect(tries.map(({ status }) => status)).toEqual([404, 404, 404, 404, 404, 404, 404]);
    expect((await harness.api(stranger, 'GET', `${api}/servers`)).json).toEqual([]);
    expect(view(await harness.api(owner, 'GET', path))).toEqual(keyed);
    expect(await servers.ownServer(owner, server.id)).toBe(true);
    expect(await servers.ownServer(stranger, server.id)).toBe(false);
    // the key is still the owner's, still opens
    await switchSsh(owner, true);
    await harness.api(owner, 'PATCH', path, { riskAcknowledged: true });
    expect((await servers.targetOf(owner, server.id)).credential.privateKey).toContain(
      'PRIVATE KEY',
    );
    const refused = await servers.targetOf(stranger, server.id).catch((error: unknown) => error);
    expect(refused).toMatchObject({ kind: 'notFound', code: 'serverNotFound' });
  });
});

describe("a server's key", () => {
  // High tier. Bug caught: the key, its body or its ciphertext in any answer (set, replace, list,
  // get, error, secrets list, change log), in a pushed websocket row or in a log line; a key
  // stored as anything but a sealed secret of kind server; a second call leaving two secrets; the
  // key missing from the scrub set; a key a user can read back through the secrets store's
  // generic reader.
  test('is write-only: no answer, push, log line or audit row carries it, and it is scrubbed', async () => {
    const user = await harness.newUser();
    const key = newKey();
    const marker = markerOf(key);
    const logged: Array<unknown> = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(console, level).mockImplementation((...args: Array<unknown>) => {
        logged.push(args);
      }),
    );
    const client = harness.connect(user);
    await client.opened;
    try {
      const server = await addServer(user);
      const set = await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, {
        privateKey: key,
      });
      expect(set.status).toBe(200);
      const keyed = view(set);
      expect(keyed.hasKey).toBe(true);
      expect(keyed.keyFingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
      const answers: Array<ApiResponse> = [
        set,
        await harness.api(user, 'GET', `${api}/servers`),
        await harness.api(user, 'GET', `${api}/servers/${server.id}`),
        await harness.api(user, 'GET', `${api}/secrets`),
        await harness.api(user, 'GET', `${api}/secrets?kind=model`),
        await harness.api(user, 'GET', `${api}/secrets/events`),
        // refused inputs must not quote the key either
        await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, {
          privateKey: `${key}\0`,
        }),
        await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, {
          privateKey: key,
          extra: key,
        }),
        await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, {
          privateKey: key.replace('END PRIVATE KEY', 'END RSA PRIVATE KEY'),
        }),
      ];
      expect(answers.map(({ status }) => status)).toEqual([
        200, 200, 200, 200, 200, 200, 400, 400, 400,
      ]);
      expect(JSON.stringify((await harness.api(user, 'GET', `${api}/secrets`)).json)).toBe('[]');

      // sealed once, as kind server, never in plain text; replacing it reuses the row
      const { default: Secret } = await import('../database/models/Secret');
      const rows = await Secret.findAll({ where: { userId: user } });
      expect(rows.map(({ kind, multiline, keyVersion }) => [kind, multiline, keyVersion])).toEqual([
        ['server', true, 1],
      ]);
      const sealed = [
        rows[0]?.ciphertext.toString('base64') ?? '',
        rows[0]?.ciphertext.toString('hex') ?? '',
      ];
      expect(rows[0]?.ciphertext.toString('utf8')).not.toContain(marker);
      const second = newKey();
      const replaced = view(
        await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, { privateKey: second }),
      );
      expect(replaced.keyFingerprint).not.toBe(keyed.keyFingerprint);
      expect(await Secret.count({ where: { userId: user } })).toBe(1);

      const events = v.parse(
        SecretEventPageSchema,
        (await harness.api(user, 'GET', `${api}/secrets/events`)).json,
      );
      expect(events.events.map(({ kind, action }) => [kind, action])).toEqual([
        ['server', 'replaced'],
        ['server', 'created'],
      ]);
      // the change log's kind filter names the key's secret by its name alone; the list's filter
      // refuses the kind outright
      const serverEvents = await harness.api(user, 'GET', `${api}/secrets/events?kind=server`);
      expect(
        v
          .parse(SecretEventPageSchema, serverEvents.json)
          .events.map(({ kind, action, name }) => [kind, action, name]),
      ).toEqual([
        ['server', 'replaced', `Server ${server.id} key`],
        ['server', 'created', `Server ${server.id} key`],
      ]);
      answers.push(serverEvents);
      expect((await harness.api(user, 'GET', `${api}/secrets?kind=server`)).status).toBe(400);
      // the scrub set holds the stored key, so an agent's output cannot show it
      const entries = await store.redactionEntries(user);
      expect(entries.map(({ value }) => value)).toEqual([second]);
      // the generic reader refuses a server key; only readServerKey opens it
      await expect(store.readSecret(user, rows[0]?.id ?? 0)).rejects.toMatchObject({
        kind: 'notFound',
      });
      expect(await store.readServerKey(user, rows[0]?.id ?? 0)).toBe(second);

      const everything = [
        ...answers.map(({ text }) => text),
        JSON.stringify(client.received),
        JSON.stringify(logged),
        JSON.stringify(
          await (
            await import('../database/models/SecretEvent')
          ).default.findAll({ where: { userId: user } }),
        ),
      ];
      for (const text of everything) {
        expect(text).not.toContain(marker);
        expect(text).not.toContain(markerOf(second));
        for (const form of sealed) expect(text).not.toContain(form);
      }
      // a key sets only through the server's own route: the generic ones refuse it
      const secretId = rows[0]?.id ?? 0;
      expect([
        (await harness.api(user, 'PATCH', `${api}/secrets/${secretId}`, { value: 'swapped value' }))
          .status,
        (await harness.api(user, 'PATCH', `${api}/secrets/${secretId}`, { name: 'renamed' }))
          .status,
        (await harness.api(user, 'DELETE', `${api}/secrets/${secretId}`)).status,
        (await harness.api(user, 'POST', `${api}/secrets/${secretId}/test`)).status,
        (await harness.api(user, 'POST', `${api}/secrets`, { kind: 'server', value: key })).status,
      ]).toEqual([400, 400, 409, 400, 400]);
    } finally {
      for (const spy of spies) spy.mockRestore();
      await client.close();
    }
  });

  // High tier (untrusted input). Bug caught: a key stored that ssh cannot use unattended, and the
  // failure named wrongly or not at all.
  test('is refused by name when it is not an unencrypted private key of a supported type', async () => {
    const user = await harness.newUser();
    const server = await addServer(user);
    const tries: Array<[string, ServersErrorCode]> = [
      ['not a key', 'keyUnreadable'],
      [
        '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----',
        'keyEncrypted',
      ],
      [
        generateKeyPairSync('x25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
        'keyTypeUnsupported',
      ],
    ];
    for (const [privateKey, code] of tries) {
      const response = await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, {
        privateKey,
      });
      expect([response.status, failure(response).code]).toEqual([400, code]);
    }
    const tooLong = await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, {
      privateKey: 'x'.repeat(16_385),
    });
    expect(tooLong.status).toBe(400);
    expect(view(await harness.api(user, 'GET', `${api}/servers/${server.id}`)).hasKey).toBe(false);
  });

  // Bug caught: a delete (of the key or the server) that leaves the sealed secret behind, a key
  // clear that is not repeatable.
  test('goes with the server, or alone when cleared', async () => {
    const user = await harness.newUser();
    const { default: Secret } = await import('../database/models/Secret');
    const server = await addServer(user);
    await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, { privateKey: newKey() });
    const cleared = view(await harness.api(user, 'DELETE', `${api}/servers/${server.id}/key`));
    expect([cleared.hasKey, cleared.keyFingerprint]).toEqual([false, null]);
    expect(await Secret.count({ where: { userId: user } })).toBe(0);
    expect(view(await harness.api(user, 'DELETE', `${api}/servers/${server.id}/key`)).hasKey).toBe(
      false,
    );
    await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, { privateKey: newKey() });
    expect(await Secret.count({ where: { userId: user } })).toBe(1);
    expect((await harness.api(user, 'DELETE', `${api}/servers/${server.id}`)).status).toBe(204);
    expect(await Secret.count({ where: { userId: user } })).toBe(0);
  });
});

describe('the SSH switch', () => {
  // Medium tier. Bug caught: the switch not stored per user, or on by default.
  test('is off by default, stored per user and returned in full', async () => {
    const user = await harness.newUser();
    const other = await harness.newUser();
    const off = v.parse(
      SshSettingsViewSchema,
      (await harness.api(user, 'GET', `${api}/server-settings`)).json,
    );
    expect(off).toEqual({ sshEnabled: false, updatedAt: null });
    const on = v.parse(
      SshSettingsViewSchema,
      (await harness.api(user, 'PATCH', `${api}/server-settings`, { sshEnabled: true })).json,
    );
    expect([on.sshEnabled, on.updatedAt === null]).toEqual([true, false]);
    expect(
      v.parse(
        SshSettingsViewSchema,
        (await harness.api(user, 'GET', `${api}/server-settings`)).json,
      ).sshEnabled,
    ).toBe(true);
    expect(
      v.parse(
        SshSettingsViewSchema,
        (await harness.api(other, 'GET', `${api}/server-settings`)).json,
      ).sshEnabled,
    ).toBe(false);
    expect(
      (await harness.api(user, 'PATCH', `${api}/server-settings`, { sshEnabled: 'yes' })).status,
    ).toBe(400);
    expect((await harness.api(user, 'PATCH', `${api}/server-settings`, {})).status).toBe(400);
  });
});

describe('targetOf', () => {
  // High tier (authorization, secrets). Bug caught: a server used with the switch off, before the
  // risk is acknowledged or with no key; the target built from anything but the stored row; the
  // key given to the wrong user.
  test('gives the target and the opened key only when the switch, the risk and the key allow it', async () => {
    const user = await harness.newUser();
    const server = await addServer(user, {
      name: 'Gate',
      host: 'Gate.Example.com',
      port: 2200,
      sshUser: 'ops',
    });
    const codeOf = async (): Promise<unknown> =>
      servers.targetOf(user, server.id).then(
        () => 'allowed',
        (error: { code?: string; kind?: string }) => [error.kind, error.code],
      );
    expect(await codeOf()).toEqual(['conflict', 'sshDisabled']);
    await switchSsh(user, true);
    expect(await codeOf()).toEqual(['conflict', 'riskNotAcknowledged']);
    await harness.api(user, 'PATCH', `${api}/servers/${server.id}`, { riskAcknowledged: true });
    expect(await codeOf()).toEqual(['conflict', 'noKey']);
    const key = newKey();
    await harness.api(user, 'PUT', `${api}/servers/${server.id}/key`, { privateKey: key });
    const { default: Server } = await import('../database/models/Server');
    await Server.update(
      { hostKey: 'ssh-ed25519 AAAA', hostKeyConfirmedAt: new Date() },
      { where: { id: server.id } },
    );
    expect(await servers.targetOf(user, server.id)).toEqual({
      target: {
        userId: user,
        serverId: server.id,
        address: 'gate.example.com',
        hostKeyAlias: `hub-server-${user}-${server.id}`,
        port: 2200,
        sshUser: 'ops',
        hostKey: 'ssh-ed25519 AAAA',
        adapter: 'direct',
      },
      credential: { privateKey: key.trim() + '\n' },
    });
    await switchSsh(user, false);
    expect(await codeOf()).toEqual(['conflict', 'sshDisabled']);
    expect(await servers.targetOf(user, 0).catch((error: { code: string }) => error.code)).toBe(
      'serverNotFound',
    );
  });
});
