import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { McpServerViewSchema } from '../../shared/validation/McpServer';
import type { McpServerView } from '../../shared/validation/McpServer';
import { ServerViewSchema } from '../../shared/validation/Server';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { loadSshdFixtures } from './sshdFixtures';
import type { SshdFixtures } from './sshdFixtures';

/*
 * The routes that put an MCP server on one of the owner's SSH servers (mcp/sshPlace.ts, mcp/servers.ts,
 * hostAccess/servers.ts deleteServer) through the real HTTP layer and a real database: the body that
 * saves the place, the view that shows it, what it refuses and what it asks of the SSH server. The
 * turn that uses it is mcp-ssh-tunnel.test.ts's. High tier (authorization, untrusted input, secrets).
 */

const api = '/api/v1';

const HUB_HOST = 'hub.test';

let harness: Harness;
let fixtures: SshdFixtures;
let originsBefore: string | undefined = undefined;

beforeAll(async () => {
  harness = await startHarness();
  originsBefore = Bun.env['WS_ALLOWED_ORIGINS'];
  Bun.env['WS_ALLOWED_ORIGINS'] = `${originsBefore ?? ''},https://${HUB_HOST}`;
});

// its own hook, so the sshd's start has a time of its own
beforeAll(async () => {
  fixtures = await loadSshdFixtures();
});

afterAll(async () => {
  if (originsBefore !== undefined) Bun.env['WS_ALLOWED_ORIGINS'] = originsBefore;
  await harness.stop();
});

const view = (json: unknown): McpServerView => v.parse(McpServerViewSchema, json);

interface World {
  user: number;
  serverId: number;
}

// A user with the SSH switch on and a server with its key and a confirmed host key (as `missing` says not).
const world = async (
  missing: 'nothing' | 'switch' | 'key' | 'hostKey' = 'nothing',
): Promise<World> => {
  const user = await harness.newUser();
  const made = await harness.api(user, 'POST', `${api}/servers`, {
    name: `box ${crypto.randomUUID()}`,
    host: fixtures.target().address,
    port: fixtures.target().port,
    sshUser: fixtures.users.admin,
  });
  expect(made.status).toBe(201);
  const { id: serverId } = v.parse(ServerViewSchema, made.json);
  if (missing !== 'key') {
    const keyed = await harness.api(user, 'PUT', `${api}/servers/${serverId}/key`, {
      privateKey: fixtures.keys.admin,
    });
    expect(keyed.status).toBe(200);
  }
  if (missing !== 'hostKey') {
    const { default: Server } = await import('../database/models/Server');
    await Server.update(
      { hostKey: fixtures.hostKey, hostKeyConfirmedAt: new Date() },
      { where: { id: serverId } },
    );
  }
  if (missing !== 'switch') {
    await harness.api(user, 'PATCH', `${api}/server-settings`, { sshEnabled: true });
  }
  return { user, serverId };
};

const place = (serverId: number): { serverId: number; port: number; path: string } => ({
  serverId,
  port: 8123,
  path: '/mcp',
});

const addUnreal = async (
  { user, serverId }: World,
  fields: Record<string, unknown> = {},
): ReturnType<Harness['api']> =>
  harness.api(user, 'POST', `${api}/mcp-servers`, {
    name: 'unreal',
    ssh: place(serverId),
    ...fields,
  });

describe('an MCP server that runs on an SSH server', () => {
  // High tier (data integrity, secrets). Bug caught: a view that lacks the place, shows a url the
  // user typed instead of the derived loopback one, claims a key, or a response or list carrying
  // the SSH server's private key.
  test('is saved with its place, shown with the derived loopback url and no key, and listed', async () => {
    const { user, serverId } = await world();
    const created = await addUnreal({ user, serverId });
    expect(created.status).toBe(201);
    expect(view(created.json)).toEqual({
      id: view(created.json).id,
      name: 'unreal',
      url: 'http://127.0.0.1:8123/mcp',
      ssh: { serverId, port: 8123, path: '/mcp' },
      database: null,
      hasKey: false,
      auth: 'none',
      oauthClientId: null,
      oauthClientSecretHeld: false,
      oauthExpiresAt: null,
      oauthRenewable: false,
      oauthSettings: null,
      oauthConnectResult: null,
      testedAt: null,
      testResult: null,
      agentIds: [],
    });
    const listed = await harness.api(user, 'GET', `${api}/mcp-servers`);
    expect(listed.json).toEqual([created.json]);
    expect(created.text + listed.text).not.toContain('PRIVATE KEY');
  });

  // High tier (untrusted input). Bug caught: a body that mixes the two addresses, gives the
  // tunnelled service a key it has no use for, or names a port or path the hub would tunnel to.
  test.each([
    ['both a url and a place', { url: 'https://mcp.example.com/mcp' }],
    ['an apiKey', { apiKey: 'a-key' }],
    ['an OAuth sign-in', { oauth: { clientId: 'a', clientSecret: 'b', refreshToken: 'c' } }],
    ['port 0', { ssh: { port: 0 } }],
    ['port 70000', { ssh: { port: 70_000 } }],
    ['a path with a query', { ssh: { path: '/mcp?x=1' } }],
    ['a path with no slash', { ssh: { path: 'mcp' } }],
    ['an unknown field in the place', { ssh: { host: 'evil.example.com' } }],
  ])('refuses a place with %s as a 400', async (_name, extra) => {
    const state = await world();
    const { ssh: sshOverride, ...rest } = extra as { ssh?: Record<string, unknown> };
    const response = await addUnreal(
      state,
      sshOverride === undefined
        ? rest
        : { ssh: { ...place(state.serverId), ...sshOverride }, ...rest },
    );
    expect(response.status).toBe(400);
    const { default: McpServer } = await import('../database/models/McpServer');
    expect(await McpServer.count({ where: { userId: state.user } })).toBe(0);
  });

  // High tier (authorization). Bug caught: another user's SSH server, or one that cannot carry the
  // tunnel yet, accepted and saved for a turn to fail on; or answered as something other than a 404
  // (which would show that the server exists).
  test.each([
    ['the SSH switch is off', 'switch', 409, 'SSH is switched off'],
    ['the server has no key', 'key', 409, 'has no private key'],
    ['its host key is not confirmed', 'hostKey', 409, 'host key'],
  ] as const)('is refused when %s', async (_name, missing, status, text) => {
    const state = await world(missing);
    const response = await addUnreal(state);
    expect(response.status).toBe(status);
    expect(response.text).toContain(text);
  });

  test("is a 404 on another user's SSH server, as on one that does not exist", async () => {
    const owner = await world();
    const stranger = await world();
    const foreign = await addUnreal({ user: stranger.user, serverId: owner.serverId });
    const missing = await addUnreal({ user: stranger.user, serverId: 2_000_000_000 });
    expect([foreign.status, missing.status]).toEqual([404, 404]);
    expect(foreign.text).toBe(missing.text);
  });

  // High tier (data integrity, secrets). Bug caught: a key or OAuth sign-in staying sealed behind a
  // tunnelled server (it would be sent to nothing but stay stored); moving to a hosted server
  // leaving the place behind; the view not following.
  test('moves between hosted and SSH, dropping the key it no longer has a use for', async () => {
    const { user, serverId } = await world();
    const hosted = await harness.api(user, 'POST', `${api}/mcp-servers`, {
      name: 'unreal',
      url: 'https://mcp.example.com/mcp',
      apiKey: 'a-key-to-drop',
    });
    expect(view(hosted.json).hasKey).toBe(true);
    const { id } = view(hosted.json);
    const { default: Secret } = await import('../database/models/Secret');

    const onSsh = await harness.api(user, 'PATCH', `${api}/mcp-servers/${id}`, {
      ssh: place(serverId),
    });
    expect(onSsh.status).toBe(200);
    expect(view(onSsh.json)).toMatchObject({
      url: 'http://127.0.0.1:8123/mcp',
      ssh: place(serverId),
      hasKey: false,
      auth: 'none',
    });
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(0);

    const withKey = await harness.api(user, 'PATCH', `${api}/mcp-servers/${id}`, {
      apiKey: 'a-key-too-late',
    });
    expect(withKey.status).toBe(409);

    const back = await harness.api(user, 'PATCH', `${api}/mcp-servers/${id}`, {
      url: 'https://mcp.example.com/mcp',
    });
    expect(view(back.json)).toMatchObject({
      url: 'https://mcp.example.com/mcp',
      ssh: null,
      database: null,
    });
  });

  // High tier (data integrity). Bug caught: an SSH server deleted out from under an MCP server that
  // runs on it, leaving a place that points at nothing; or kept for good after the MCP server is gone.
  test('keeps its SSH server from being deleted until it is gone', async () => {
    const state = await world();
    const created = view((await addUnreal(state)).json);
    const refused = await harness.api(state.user, 'DELETE', `${api}/servers/${state.serverId}`);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: 'usedByMcpServer' });
    expect((refused.json as { error: string }).error).toContain('MCP server "unreal"');

    const deleted = await harness.api(state.user, 'DELETE', `${api}/mcp-servers/${created.id}`);
    expect(deleted.status).toBe(204);
    const free = await harness.api(state.user, 'DELETE', `${api}/servers/${state.serverId}`);
    expect(free.status).toBe(204);
  });

  // High tier (untrusted input, SSRF). Bug caught: a Connect on a tunnelled server running OAuth
  // discovery against its derived url, which from the hub is the hub's own loopback on any port the
  // owner saved: plain-http requests there, and an error that tells whether something listens.
  test('refuses an OAuth Connect with a 400 and sends nothing to the saved port', async () => {
    const state = await world();
    const requests: Array<string> = [];
    const listener = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => {
        requests.push(request.url);
        return new Response('{}', { status: 200 });
      },
    });
    try {
      const created = await harness.api(state.user, 'POST', `${api}/mcp-servers`, {
        name: 'unreal',
        ssh: { ...place(state.serverId), port: listener.port },
      });
      expect(created.status).toBe(201);
      // as the browser makes it, at the hub's https name: an address the hub is set up to be reached at
      const started = await fetch(
        `${harness.baseUrl}${api}/mcp-servers/${view(created.json).id}/oauth/start`,
        {
          method: 'POST',
          headers: {
            host: HUB_HOST,
            'content-type': 'application/json',
            'x-test-user': String(state.user),
          },
          body: JSON.stringify({ clientId: 'a-client', clientSecret: 'a-secret' }),
        },
      );
      const startedText = await started.text();
      expect(started.status).toBe(400);
      expect(startedText).toContain('no sign-in');
      expect(requests).toEqual([]);
    } finally {
      await listener.stop(true);
    }
  });
});
