import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as v from 'valibot';
import { McpServerViewSchema, McpTestResultSchema } from '../../shared/validation/McpServer';
import type { McpServerView } from '../../shared/validation/McpServer';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { FAKE_MCP_URL } from './fakeMcpServer';

/*
 * The database entries of /api/v1/mcp-servers (modules/mcp/servers.ts, modules/mcp/database) through
 * the real HTTP layer and a real database, the Test against the project's own Postgres. High tier
 * (secrets, authorization, untrusted input): the password is write-only and sealed, the host and
 * name the hub dials are shaped by the schema, and another user's entry is a 404. A call's limits
 * are mcp-database-postgres.test.ts's, the turn that uses an entry mcp-database-turn.test.ts's.
 */

const PASSWORD = `pw-${crypto.randomUUID()}`;
const NEW_PASSWORD = `pw2-${crypto.randomUUID()}`;
const api = '/api/v1';

let harness: Harness;
let logged: Array<string> = [];
let adminBefore: string | undefined = undefined;

const postgresHost = Bun.env['POSTGRES_HOST'] ?? '127.0.0.1';
const postgresPort = Number(Bun.env['POSTGRES_PORT'] ?? 5432);

beforeAll(async () => {
  harness = await startHarness();
  adminBefore = Bun.env['HUB_ADMIN_USER_ID'];
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    spyOn(console, method).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(' '));
    });
  }
});

afterAll(async () => {
  if (adminBefore === undefined) delete Bun.env['HUB_ADMIN_USER_ID'];
  else Bun.env['HUB_ADMIN_USER_ID'] = adminBefore;
  await harness.stop();
});

const view = (json: unknown): McpServerView => v.parse(McpServerViewSchema, json);

// A user the address policy lets reach the loopback Postgres (only the hub admin may).
const adminUser = async (): Promise<number> => {
  const user = await harness.newUser();
  Bun.env['HUB_ADMIN_USER_ID'] = String(user);
  return user;
};

const databaseBody = (
  fields: Record<string, unknown> = {},
  database: Record<string, unknown> = {},
): Record<string, unknown> => ({
  name: `shop_${crypto.randomUUID().slice(0, 8).replaceAll('-', '')}`.replace(
    /^shop_(\d)/,
    'shop_a$1',
  ),
  database: {
    kind: 'postgres',
    host: postgresHost,
    port: postgresPort,
    name: 'postgres',
    username: Bun.env['DB_ADMIN_USER'] ?? '',
    password: Bun.env['DB_ADMIN_PASSWORD'] ?? '',
    tls: false,
    ...database,
  },
  ...fields,
});

const addDatabase = async (
  user: number,
  fields: Record<string, unknown> = {},
  database: Record<string, unknown> = {},
): Promise<McpServerView> => {
  const created = await harness.api(
    user,
    'POST',
    `${api}/mcp-servers`,
    databaseBody(fields, database),
  );
  expect(created.status).toBe(201);
  return view(created.json);
};

describe('a database entry', () => {
  // High tier (secrets). Bug caught: the password in an answer, list, push or log line, kept as
  // plain text, or shown to the agent's scrubbing as unknown.
  test('is created, listed, edited and deleted without the password ever coming back', async () => {
    logged = [];
    const user = await adminUser();
    const created = await addDatabase(user, {}, { password: PASSWORD, caPem: null });
    expect(created).toMatchObject({
      url: `postgres://${postgresHost}:${postgresPort}`,
      ssh: null,
      hasKey: true,
      database: {
        kind: 'postgres',
        host: postgresHost,
        port: postgresPort,
        name: 'postgres',
        username: Bun.env['DB_ADMIN_USER'],
        tls: false,
        caPem: null,
        bastionServerId: null,
        hasPassword: true,
      },
      testedAt: null,
      testResult: null,
      agentIds: [],
    });
    expect((await harness.api(user, 'GET', `${api}/mcp-servers`)).json).toEqual([created]);

    const { default: Secret } = await import('../database/models/Secret');
    const { default: McpServer } = await import('../database/models/McpServer');
    const row = await McpServer.findByPk(created.id);
    const secret = await Secret.findByPk(row?.secretId ?? 0);
    expect(secret?.kind).toBe('mcp');
    expect(JSON.stringify(secret?.toJSON())).not.toContain(PASSWORD);
    const { redactionEntries } = await import('../modules/secrets/redactionEntries');
    expect((await redactionEntries(user)).map(({ value }) => value)).toContain(PASSWORD);

    const moved = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      database: {
        ...(databaseBody()['database'] as object),
        password: undefined,
        port: postgresPort,
        name: 'template1',
      },
    });
    expect(view(moved.json).database).toMatchObject({ name: 'template1', hasPassword: true });
    const replaced = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      database: { ...(databaseBody()['database'] as object), password: NEW_PASSWORD },
    });
    expect(view(replaced.json).database?.hasPassword).toBe(true);
    const removed = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      database: { ...(databaseBody()['database'] as object), password: null },
    });
    expect(view(removed.json)).toMatchObject({ hasKey: false, database: { hasPassword: false } });
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(0);

    const deleted = await harness.api(user, 'DELETE', `${api}/mcp-servers/${created.id}`);
    expect(deleted.status).toBe(204);
    expect((await harness.api(user, 'GET', `${api}/mcp-servers`)).json).toEqual([]);
    const said = [JSON.stringify(created), JSON.stringify(replaced.json), ...logged].join('\n');
    for (const secretText of [PASSWORD, NEW_PASSWORD]) expect(said).not.toContain(secretText);
  });

  // High tier (data integrity). Bug caught: a Test result left standing after the address it was
  // about changed.
  test('clears its last Test when the address changes', async () => {
    const user = await adminUser();
    const created = await addDatabase(user);
    const tested = v.parse(
      McpTestResultSchema,
      (await harness.api(user, 'POST', `${api}/mcp-servers/${created.id}/test`)).json,
    );
    expect(tested.ok).toBe(true);
    expect(tested.tools.map(({ name }) => name)).toEqual(['query']);
    const stored = view((await harness.api(user, 'GET', `${api}/mcp-servers`)).json[0]);
    expect(stored.testResult?.ok).toBe(true);
    const patched = await harness.api(user, 'PATCH', `${api}/mcp-servers/${created.id}`, {
      database: {
        ...(databaseBody()['database'] as object),
        password: undefined,
        name: 'template1',
      },
    });
    expect(view(patched.json)).toMatchObject({ testedAt: null, testResult: null });
  });

  // High tier (secrets). Bug caught: a database that cannot be reached or refuses the login
  // throwing, hanging or echoing the password.
  test('has a Test that says why a wrong login or a closed port failed, without the password', async () => {
    logged = [];
    const user = await adminUser();
    const wrong = await addDatabase(user, {}, { password: PASSWORD });
    const refused = v.parse(
      McpTestResultSchema,
      (await harness.api(user, 'POST', `${api}/mcp-servers/${wrong.id}/test`)).json,
    );
    expect(refused.ok).toBe(false);
    expect(refused.error).toBeTruthy();
    const closed = await addDatabase(user, {}, { port: 1 });
    const unreachable = v.parse(
      McpTestResultSchema,
      (await harness.api(user, 'POST', `${api}/mcp-servers/${closed.id}/test`)).json,
    );
    expect(unreachable.ok).toBe(false);
    const said = [JSON.stringify(refused), JSON.stringify(unreachable), ...logged].join('\n');
    expect(said).not.toContain(PASSWORD);
  });

  // High tier (data integrity). Bug caught: a Redis entry saved with a made-up username when none
  // was given (the login would then be ACL user "x", not legacy AUTH), or one the view cannot show.
  test('keeps a Redis entry without a username as none, left out or null, and edits it back', async () => {
    const user = await adminUser();
    const redis = { kind: 'redis', port: 6379, name: null, tls: false };
    const withoutKey = databaseBody({}, redis);
    delete (withoutKey['database'] as Record<string, unknown>)['username'];
    const left = view((await harness.api(user, 'POST', `${api}/mcp-servers`, withoutKey)).json);
    expect(left.database?.username).toBeNull();
    const nulled = await addDatabase(user, {}, { ...redis, username: null });
    expect(nulled.database?.username).toBeNull();
    const named = await harness.api(user, 'PATCH', `${api}/mcp-servers/${nulled.id}`, {
      database: { ...(databaseBody({}, redis)['database'] as object), username: 'cache_reader' },
    });
    expect(view(named.json).database?.username).toBe('cache_reader');
    const cleared = await harness.api(user, 'PATCH', `${api}/mcp-servers/${nulled.id}`, {
      database: { ...(databaseBody({}, redis)['database'] as object), username: null },
    });
    expect(view(cleared.json).database?.username).toBeNull();
  });

  // High tier (untrusted input). Bug caught: a host or name that reaches the hub's dial or an ssh
  // forward operand with a character that changes where it goes, or an entry that mixes a database
  // with a url, ssh place or key.
  test.each([
    ['a host with a port in it', { host: 'db.internal:5432' }],
    ['a host with a path', { host: 'db.internal/x' }],
    ['a host with a space', { host: 'db internal' }],
    ['an empty host', { host: '' }],
    ['a port of 0', { port: 0 }],
    ['a port past 65535', { port: 65_536 }],
    ['an unknown kind', { kind: 'oracle' }],
    ['a Redis name that is not a number', { kind: 'redis', name: 'cache' }],
    ['a name with a line break', { name: 'a\nb' }],
    ['a password with a line break', { password: 'a\nb' }],
    ['an empty user', { username: '' }],
    ['a Postgres login with no username', { username: null }],
    ['a MySQL login with no username', { kind: 'mysql', username: null }],
    ['a CA that is not a certificate', { caPem: 'hello' }],
    ['a field it does not know', { sslmode: 'disable' }],
  ])('refuses %s', async (_what, fields) => {
    const user = await adminUser();
    const refused = await harness.api(user, 'POST', `${api}/mcp-servers`, databaseBody({}, fields));
    expect(refused.status).toBe(400);
    expect(refused.text).not.toContain(PASSWORD);
  });

  test.each([
    ['a url', { url: FAKE_MCP_URL }],
    ['an API key', { apiKey: 'abc' }],
    ['an ssh place', { ssh: { serverId: 1, port: 8000, path: '/mcp' } }],
    ['an OAuth sign-in', { oauth: { clientId: 'a', clientSecret: 'b', refreshToken: 'c' } }],
  ])('refuses one that also has %s', async (_what, fields) => {
    const user = await adminUser();
    const refused = await harness.api(user, 'POST', `${api}/mcp-servers`, databaseBody(fields));
    expect(refused.status).toBe(400);
  });

  // High tier (data integrity). Bug caught: a database turned into a hosted server (or the
  // reverse) through PATCH, leaving a sealed password as an API key header.
  test('is only edited as a database, and a hosted server only as a hosted server', async () => {
    const user = await adminUser();
    const database = await addDatabase(user);
    const hosted = view(
      (
        await harness.api(user, 'POST', `${api}/mcp-servers`, {
          name: 'hosted',
          url: FAKE_MCP_URL,
        })
      ).json,
    );
    const attempts = [
      await harness.api(user, 'PATCH', `${api}/mcp-servers/${database.id}`, { url: FAKE_MCP_URL }),
      await harness.api(user, 'PATCH', `${api}/mcp-servers/${database.id}`, { apiKey: 'abc' }),
      await harness.api(user, 'PATCH', `${api}/mcp-servers/${hosted.id}`, databaseBody()),
    ];
    expect(attempts.map(({ status }) => status)).toEqual([409, 409, 409]);
  });

  // High tier (authorization). Bug caught: one user reading, changing, testing or deleting another's
  // entry.
  test("is another user's 404 on every route, and not in their list", async () => {
    const user = await adminUser();
    const other = await harness.newUser();
    const mine = await addDatabase(user);
    const attempts = [
      await harness.api(other, 'PATCH', `${api}/mcp-servers/${mine.id}`, {
        database: databaseBody()['database'],
      }),
      await harness.api(other, 'DELETE', `${api}/mcp-servers/${mine.id}`),
      await harness.api(other, 'POST', `${api}/mcp-servers/${mine.id}/test`),
    ];
    expect(attempts.map(({ status }) => status)).toEqual([404, 404, 404]);
    expect((await harness.api(other, 'GET', `${api}/mcp-servers`)).json).toEqual([]);
  });

  // High tier (authorization). Bug caught: a bastion that is another user's SSH server, or one that
  // does not exist, reaching the connector.
  test("refuses a bastion that is not the owner's SSH server", async () => {
    const [user, other] = [await adminUser(), await harness.newUser()];
    const theirs = await harness.api(other, 'POST', `${api}/servers`, {
      name: 'theirs',
      host: 'jump.example.com',
      sshUser: 'me',
    });
    const refused = await harness.api(
      user,
      'POST',
      `${api}/mcp-servers`,
      databaseBody({}, { bastionServerId: (theirs.json as { id: number }).id }),
    );
    expect(refused.status).toBe(404);
    const missing = await harness.api(
      user,
      'POST',
      `${api}/mcp-servers`,
      databaseBody({}, { bastionServerId: 999_999 }),
    );
    expect(missing.status).toBe(404);
  });
});
