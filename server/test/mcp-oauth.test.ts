import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as v from 'valibot';
import { McpServerViewSchema, McpTestResultSchema } from '../../shared/validation/McpServer';
import type { McpServerView, McpTestResult } from '../../shared/validation/McpServer';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { FAKE_MCP_URL, startFakeMcpServer } from './fakeMcpServer';
import type { FakeMcpServer } from './fakeMcpServer';
import { startFakeOAuth } from './fakeOAuthServer';
import type { FakeOAuth, FakeOAuthOptions } from './fakeOAuthServer';

/*
 * An MCP server that signs in with OAuth (modules/mcp/bearerToken.ts, oauthRefresh.ts,
 * connectServer.ts) through the real HTTP layer and a real database, against a fake token endpoint
 * and a fake MCP server at the network boundary. High tier (secrets, concurrency over a rotating
 * credential, untrusted input): a refresh token that is not saved or is used twice kills the link
 * for good, and a secret in a view, an error or a log line is a leak. Run with the compose stack up:
 * see harness.ts.
 */

const api = '/api/v1';
const CLIENT_ID = '1234.5678';
const unique = (prefix: string): string => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
const GONE_MESSAGE = (code: string): string =>
  `sign-in expired or revoked (${code}): run the OAuth sign-in again and paste a new refresh token`;

let harness: Harness;
let remote: typeof import('../modules/mcp/remoteClient');
let logged: Array<string> = [];
const started: Array<FakeMcpServer> = [];

beforeAll(async () => {
  harness = await startHarness();
  remote = await import('../modules/mcp/remoteClient');
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    spyOn(console, method).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(' '));
    });
  }
});

afterAll(async () => {
  remote.useRemoteFetch();
  await Promise.all(started.map(async (server) => server.stop()));
  await harness.stop();
});

interface Scene {
  mcp: FakeMcpServer;
  oauth: FakeOAuth;
  user: number;
  server: McpServerView;
  clientSecret: string;
  firstRefreshToken: string;
  // false: the fake MCP server refuses every token the endpoint issues from now on
  accepting: { issuedTokens: boolean };
  // every secret value that was ever in play: none may appear in anything the hub says
  secrets: () => Array<string>;
}

const view = (json: unknown): McpServerView => v.parse(McpServerViewSchema, json);

const setup = async (
  options: Partial<Pick<FakeOAuthOptions, 'expiresIn' | 'slackStyle' | 'delayMs'>> = {},
): Promise<Scene> => {
  const clientSecret = unique('clientsecret');
  const firstRefreshToken = unique('refreshtoken');
  const accepting = { issuedTokens: true };
  const mcp = startFakeMcpServer('never-issued');
  started.push(mcp);
  const oauth = startFakeOAuth({
    clientId: CLIENT_ID,
    clientSecret,
    refreshToken: firstRefreshToken,
    expiresIn: 3600,
    onIssue: (token) => {
      if (accepting.issuedTokens) mcp.acceptOnly(token);
    },
    ...options,
  });
  remote.useRemoteFetch(oauth.fetchWith(mcp.fetchTo));
  const user = await harness.newUser();
  const created = await harness.api(user, 'POST', `${api}/mcp-servers`, {
    name: `srv_a${crypto.randomUUID().slice(0, 8).replaceAll('-', '')}`,
    url: FAKE_MCP_URL,
    oauth: { clientId: CLIENT_ID, clientSecret, refreshToken: firstRefreshToken },
  });
  expect(created.status).toBe(201);
  return {
    mcp,
    oauth,
    user,
    server: view(created.json),
    clientSecret,
    firstRefreshToken,
    accepting,
    secrets: () => [
      clientSecret,
      firstRefreshToken,
      oauth.currentRefreshToken(),
      ...mcp.authorizations.flatMap((header) => (header === null ? [] : [header.slice(7)])),
    ],
  };
};

const test_ = async (scene: Scene): Promise<McpTestResult> => {
  const tested = await harness.api(
    scene.user,
    'POST',
    `${api}/mcp-servers/${scene.server.id}/test`,
  );
  expect(tested.status).toBe(200);
  return v.parse(McpTestResultSchema, tested.json);
};

const expectNoSecret = (said: Array<string>, secrets: Array<string>): void => {
  const text = said.join('\n');
  for (const secret of secrets) expect(text).not.toContain(secret);
};

const storedState = async (scene: Scene): Promise<Record<string, unknown>> => {
  const { default: McpServer } = await import('../database/models/McpServer');
  const { readMcpKey } = await import('../modules/secrets/store');
  const row = await McpServer.findByPk(scene.server.id);
  return JSON.parse(await readMcpKey(scene.user, row?.oauthSecretId ?? 0)) as Record<
    string,
    unknown
  >;
};

describe('an MCP server that signs in with OAuth', () => {
  // High tier (secrets). Bug caught: a view or push carrying the secret, refresh token or access
  // token; the sign-in not sealed as a secret of its own kind; a first connection that sends no
  // token or the wrong one; the client secret sent anywhere but the token endpoint's POST body.
  test('is shown by its client ID only, connects with a token fresh from the endpoint, and keeps the sign-in sealed', async () => {
    logged = [];
    const scene = await setup();
    expect(scene.server).toMatchObject({
      auth: 'oauth',
      oauthClientId: CLIENT_ID,
      hasKey: false,
      testedAt: null,
    });

    const result = await test_(scene);
    expect(result.ok).toBe(true);
    expect(result.tools).toHaveLength(2);
    expect(scene.oauth.tokenRequests).toEqual([
      {
        clientId: CLIENT_ID,
        clientSecret: scene.clientSecret,
        refreshToken: scene.firstRefreshToken,
        grantType: 'refresh_token',
        authorization: null,
      },
    ]);
    expect(scene.mcp.authorizations.at(-1)).toMatch(/^Bearer access_1_/);

    // a second connection reuses the cached token: no second call to the endpoint
    expect((await test_(scene)).ok).toBe(true);
    expect(scene.oauth.tokenRequests).toHaveLength(1);

    const listed = await harness.api(scene.user, 'GET', `${api}/mcp-servers`);
    expect(view(listed.json[0])).toMatchObject({ auth: 'oauth', oauthClientId: CLIENT_ID });
    const socket = harness.connect(scene.user);
    try {
      await socket.opened;
      await harness.api(scene.user, 'PATCH', `${api}/mcp-servers/${scene.server.id}`, {
        name: 'renamed_srv',
      });
      const pushed = await socket.next((message) =>
        JSON.stringify(message).includes('renamed_srv'),
      );
      expect(JSON.stringify(pushed)).toContain(CLIENT_ID);
      expectNoSecret([JSON.stringify(socket.received)], scene.secrets());
    } finally {
      socket.close();
    }

    const { default: Secret } = await import('../database/models/Secret');
    const { default: McpServer } = await import('../database/models/McpServer');
    const row = await McpServer.findByPk(scene.server.id);
    const secret = await Secret.findByPk(row?.oauthSecretId ?? 0);
    expect(secret?.kind).toBe('mcp');
    expectNoSecret([JSON.stringify(secret?.toJSON())], scene.secrets());
    const generic = [
      await harness.api(scene.user, 'PATCH', `${api}/secrets/${secret?.id}`, {
        name: 'taken over',
      }),
      await harness.api(scene.user, 'DELETE', `${api}/secrets/${secret?.id}`),
      await harness.api(scene.user, 'GET', `${api}/secrets`),
    ];
    expect(generic.map(({ status }) => status)).toEqual([400, 409, 200]);
    expect(await Secret.count({ where: { id: secret?.id } })).toBe(1);
    expectNoSecret(
      [JSON.stringify(listed.json), ...generic.map(({ text }) => text), ...logged],
      scene.secrets(),
    );
  });

  // High tier (concurrency over a rotating credential). Bug caught: a refresh that keeps the old
  // refresh token (the next refresh then fails for good), a token reused after it expires, or one
  // renewed too late. Slack kills the old refresh token the moment the new one is issued, and the
  // fake does too, so the second renewal succeeds only on the saved rotated token.
  test('renews a token that is about to expire, and saves the rotated refresh token with it', async () => {
    const scene = await setup({ expiresIn: 60 });
    expect((await test_(scene)).ok).toBe(true);
    const first = await storedState(scene);
    expect(first['refreshToken']).toBe(scene.oauth.currentRefreshToken());
    expect(first['refreshToken']).not.toBe(scene.firstRefreshToken);
    expect(first['accessToken']).toBe(scene.mcp.authorizations.at(-1)?.slice(7));

    // 60 s left is inside the margin, so this connection renews again, with the rotated token
    expect((await test_(scene)).ok).toBe(true);
    expect(scene.oauth.tokenRequests.map((request) => request.refreshToken)).toEqual([
      scene.firstRefreshToken,
      String(first['refreshToken']),
    ]);
    expect((await storedState(scene))['refreshToken']).toBe(scene.oauth.currentRefreshToken());
  });

  // High tier. Bug caught: a 401 that fails the connection although a renewal would cure it, a retry
  // that loops, or a renewal that does not replace the refused token.
  test('on a 401 renews once and connects once more', async () => {
    const scene = await setup();
    expect((await test_(scene)).ok).toBe(true);
    const refused = scene.mcp.authorizations.at(-1);
    // the server stops accepting the cached token, which the hub still thinks fresh for an hour
    scene.mcp.acceptOnly('revoked');
    const callsBefore = scene.oauth.tokenRequests.length;
    const authorizationsBefore = scene.mcp.authorizations.length;

    expect((await test_(scene)).ok).toBe(true);
    expect(scene.oauth.tokenRequests).toHaveLength(callsBefore + 1);
    const sent = scene.mcp.authorizations.slice(authorizationsBefore);
    expect(sent[0]).toBe(refused as string);
    expect(sent.at(-1)).not.toBe(refused as string);
    expect(sent.at(-1)).toMatch(/^Bearer access_2_/);

    // an endpoint that refuses the renewal is a failure naming that
    scene.oauth.refuseWith('server_error');
    scene.mcp.acceptOnly('revoked');
    const failed = await test_(scene);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('server_error');
  });

  // High tier. Bug caught: a connect that renews and retries in a loop against a server that
  // refuses even the token it was just issued, or that reports it as a server with no tools.
  test('on a 401 for the fresh token too, renews once, retries once and fails naming the 401', async () => {
    const scene = await setup();
    scene.accepting.issuedTokens = false;
    scene.mcp.acceptOnly('revoked');
    const failed = await test_(scene);
    expect(failed).toMatchObject({ ok: false, tools: [] });
    expect(failed.error).toContain('rejected the OAuth access token');
    // the cache was empty: one renewal to connect, one more after the 401, and no third attempt
    expect(scene.oauth.tokenRequests).toHaveLength(2);
    expect(scene.mcp.authorizations).toHaveLength(2);
  });

  // High tier (concurrency). Bug caught: two connections refreshing with the same refresh token at
  // once, which makes one fail and can kill the link; a waiter that renews again instead of using
  // the token the first one just made, whether the token was missing or refused.
  test('makes one call to the token endpoint for connections that start together', async () => {
    const scene = await setup({ delayMs: 150 });
    const { default: McpServer } = await import('../database/models/McpServer');
    const { connectServer } = await import('../modules/mcp/connectServer');
    const row = await McpServer.findByPk(scene.server.id);
    if (row === null) throw new Error('the server is missing');
    const connectAll = async (count: number): Promise<Array<boolean>> => {
      const attempts = await Promise.all(
        Array.from({ length: count }, async () => connectServer(row)),
      );
      await Promise.all(
        attempts.map(async (attempt) => (attempt.ok ? attempt.connection.close() : undefined)),
      );
      return attempts.map(({ ok }) => ok);
    };

    expect(await connectAll(6)).toEqual(Array.from({ length: 6 }, () => true));
    expect(scene.oauth.tokenRequests).toHaveLength(1);

    // the cached token is refused to all of them at once: still one more renewal, not six
    scene.mcp.acceptOnly('revoked');
    expect(await connectAll(6)).toEqual(Array.from({ length: 6 }, () => true));
    expect(scene.oauth.tokenRequests).toHaveLength(2);
    expect(scene.oauth.tokenRequests[1]?.refreshToken).not.toBe(scene.firstRefreshToken);
  });

  // High tier (concurrency over a rotating credential). Bug caught: a token that dies inside a
  // turn (the hourly job connects, runs minutes, then sends its message) failing the tool call
  // instead of renewing; calls that 401 together each renewing.
  test('renews and retries a tool call the server refuses with a 401, once', async () => {
    logged = [];
    const scene = await setup({ delayMs: 100 });
    const { default: McpServer } = await import('../database/models/McpServer');
    const { connectServer } = await import('../modules/mcp/connectServer');
    const row = await McpServer.findByPk(scene.server.id);
    if (row === null) throw new Error('the server is missing');
    const connected = await connectServer(row);
    if (!connected.ok) throw new Error(connected.error);
    const { connection } = connected;
    const args = { prompt: 'a cat' };
    try {
      expect((await connection.call('make_model', args)).isError).toBeUndefined();
      expect(scene.oauth.tokenRequests).toHaveLength(1);

      // the token dies mid-turn: four calls start together and all get the 401
      scene.mcp.acceptOnly('revoked');
      const callsBefore = scene.mcp.calls.length;
      const results = await Promise.all(
        Array.from({ length: 4 }, async () => connection.call('make_model', args)),
      );
      expect(results.map((result) => result.isError)).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(scene.oauth.tokenRequests).toHaveLength(2);
      expect(scene.mcp.calls).toHaveLength(callsBefore + 4);
      const renewedHeader = scene.mcp.calls.at(-1)?.authorization;
      expect(renewedHeader).toMatch(/^Bearer access_2_/);

      // the renewed connection keeps serving later calls without another renewal
      expect((await connection.call('make_model', args)).isError).toBeUndefined();
      expect(scene.oauth.tokenRequests).toHaveLength(2);
    } finally {
      await connection.close();
    }
  });

  // High tier. Bug caught: a retried tool call that is refused again (the server accepts the token
  // to connect and refuses the call) retried once more, or returned as a success.
  test('on a 401 mid-turn, a retried call refused again is the tool error, after one retry', async () => {
    logged = [];
    const scene = await setup();
    const { default: McpServer } = await import('../database/models/McpServer');
    const { connectServer } = await import('../modules/mcp/connectServer');
    const row = await McpServer.findByPk(scene.server.id);
    if (row === null) throw new Error('the server is missing');
    const connected = await connectServer(row);
    if (!connected.ok) throw new Error(connected.error);
    try {
      scene.mcp.refuseToolCalls(true);
      const result = await connected.connection.call('make_model', { prompt: 'a cat' });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('401');
      expect(scene.oauth.tokenRequests).toHaveLength(2);
      expect(scene.mcp.refusedToolCalls()).toBe(2);
      expectNoSecret([JSON.stringify(result.content), ...logged], scene.secrets());
    } finally {
      await connected.connection.close();
    }
  });

  // High tier. Bug caught: a retry that loops on a server that keeps refusing, and a failed renewal
  // reported as a success or as the bare 401 with no word on what to do.
  test.each([
    ['a second 401 is the tool error', false, '401'],
    [
      'a refused renewal is a tool error that says to sign in again',
      true,
      GONE_MESSAGE('invalid_grant'),
    ],
  ])('on a 401 mid-turn, %s', async (_what, refuseRenewal, expected) => {
    logged = [];
    const scene = await setup();
    const { default: McpServer } = await import('../database/models/McpServer');
    const { connectServer } = await import('../modules/mcp/connectServer');
    const row = await McpServer.findByPk(scene.server.id);
    if (row === null) throw new Error('the server is missing');
    const connected = await connectServer(row);
    if (!connected.ok) throw new Error(connected.error);
    try {
      scene.mcp.acceptOnly('revoked');
      scene.accepting.issuedTokens = false;
      if (refuseRenewal) scene.oauth.refuseWith('invalid_grant');
      const authorizationsBefore = scene.mcp.authorizations.length;
      const result = await connected.connection.call('make_model', { prompt: 'a cat' });
      const text = JSON.stringify(result.content);
      expect(result.isError).toBe(true);
      expect(text).toContain(expected);
      // one renewal attempt, and no retry loop: the refused call and at most one retried call
      expect(scene.oauth.tokenRequests).toHaveLength(2);
      expect(scene.mcp.authorizations.length - authorizationsBefore).toBeLessThanOrEqual(
        refuseRenewal ? 1 : 4,
      );
      expectNoSecret([text, ...logged], scene.secrets());
    } finally {
      await connected.connection.close();
    }
  });

  // High tier (untrusted input). Bug caught: a refused refresh that is a server with no tools, a
  // message that does not say what to do, Slack's 200-with-ok:false read as a success or as noise,
  // and the secrets echoed back by the endpoint's own words.
  test.each([
    ['an OAuth invalid_grant', { slackStyle: false }, 'invalid_grant'],
    ["Slack's 200 ok:false", { slackStyle: true }, 'invalid_refresh_token'],
  ])('shows %s as a failed server that says to sign in again', async (_what, options, code) => {
    logged = [];
    const scene = await setup(options);
    scene.oauth.refuseWith(code, `no good: ${scene.clientSecret} ${scene.firstRefreshToken}`);
    const result = await test_(scene);
    expect(result).toEqual({ ok: false, tools: [], error: GONE_MESSAGE(code) });
    const stored = view((await harness.api(scene.user, 'GET', `${api}/mcp-servers`)).json[0]);
    expect(stored.testResult).toEqual(result);
    expectNoSecret([JSON.stringify(result), ...logged], scene.secrets());

    // a turn tells the agent the server could not be reached, with the same words
    const { default: McpServer } = await import('../database/models/McpServer');
    const { connectTurnServers } = await import('../modules/mcp/turnServers');
    const row = await McpServer.findByPk(scene.server.id);
    if (row === null) throw new Error('the server is missing');
    const turn = await connectTurnServers(
      [{ ...row.toJSON(), database: null }],
      new AbortController().signal,
    );
    expect(turn.toolNames).toEqual([]);
    expect(turn.failures.join('\n')).toContain(GONE_MESSAGE(code));
  });

  // High tier (untrusted input). Bug caught: an answer from the token endpoint that is not a token
  // (no access token, HTTP error page echoing the request) taken as a sign-in, or leaking it.
  test('does not echo the sign-in when the token endpoint answers with garbage', async () => {
    logged = [];
    const scene = await setup();
    remote.useRemoteFetch(async (input, init) => {
      if (String(input) === 'https://auth.test.invalid/oauth/token') {
        return new Response(
          `oops ${init?.body instanceof URLSearchParams ? init.body.toString() : ''}`,
          { status: 502 },
        );
      }
      return (await scene.oauth.handle(String(input), init)) ?? scene.mcp.fetchTo(input, init);
    });
    const result = await test_(scene);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('could not refresh the OAuth access token');
    expectNoSecret([JSON.stringify(result), ...logged], scene.secrets());
  });
});

describe('the oauth field of an MCP server', () => {
  const good = { clientId: CLIENT_ID, clientSecret: 'cs', refreshToken: 'rt' };
  const create = async (user: number, fields: Record<string, unknown>) =>
    harness.api(user, 'POST', `${api}/mcp-servers`, {
      name: `srv_a${crypto.randomUUID().slice(0, 8).replaceAll('-', '')}`,
      url: FAKE_MCP_URL,
      ...fields,
    });

  // High tier (untrusted input). Bug caught: a half-filled, empty, mistyped or both-ways sign-in
  // stored, or a refusal that does not name the field, or quotes the secret back.
  test.each([
    ['no clientId', { clientSecret: 'cs', refreshToken: 'rt' }, 'oauth.clientId'],
    ['no clientSecret', { clientId: 'id', refreshToken: 'rt' }, 'oauth.clientSecret'],
    ['no refreshToken', { clientId: 'id', clientSecret: 'cs' }, 'oauth.refreshToken'],
    ['an empty clientId', { ...good, clientId: '' }, 'oauth.clientId'],
    ['a blank clientSecret', { ...good, clientSecret: '   ' }, 'oauth.clientSecret'],
    ['a number refreshToken', { ...good, refreshToken: 12_345 }, 'oauth.refreshToken'],
    ['a refresh token with a space', { ...good, refreshToken: 'two words' }, 'oauth.refreshToken'],
    ['an unknown field', { ...good, scope: 'x' }, 'oauth.scope'],
  ])('refuses %s, naming the field', async (_what, oauth, path) => {
    const user = await harness.newUser();
    const refused = await create(user, { oauth });
    expect(refused.status).toBe(400);
    expect((refused.json.issues as Array<{ path: string }>).map((issue) => issue.path)).toContain(
      path,
    );
    expect(refused.text).not.toContain('two words');
    const patched = await harness.api(
      user,
      'PATCH',
      `${api}/mcp-servers/${(await create(user, {})).json.id}`,
      {
        oauth,
      },
    );
    expect(patched.status).toBe(400);
  });

  // High tier (data integrity). Bug caught: a server with a key and an OAuth sign-in at once (the
  // database refuses it with a 500 instead of the 400), the refusal not naming both fields, a switch
  // that leaves the old secret behind, or a left-out field that clears what is stored.
  test('is refused with an apiKey, and setting one way of signing in clears the other', async () => {
    const user = await harness.newUser();
    const both = await create(user, { apiKey: 'key_one', oauth: good });
    expect(both.status).toBe(400);
    expect(both.text).toContain('apiKey');
    expect(both.text).toContain('oauth');

    const { default: Secret } = await import('../database/models/Secret');
    const server = view((await create(user, { apiKey: 'key_one' })).json);
    expect(server).toMatchObject({ auth: 'key', hasKey: true, oauthClientId: null });
    const url = `${api}/mcp-servers/${server.id}`;
    const patchBoth = await harness.api(user, 'PATCH', url, { apiKey: 'key_two', oauth: good });
    expect(patchBoth.status).toBe(400);

    // the bodies the client sends when it switches (McpServersPage.test.tsx) pass the real schema
    const switched = await harness.api(user, 'PATCH', url, { oauth: good, apiKey: null });
    expect(switched.status).toBe(200);
    expect(view(switched.json)).toMatchObject({ auth: 'oauth', hasKey: false });
    await harness.api(user, 'PATCH', url, { apiKey: 'key_two' });
    const toOAuth = view((await harness.api(user, 'PATCH', url, { oauth: good })).json);
    expect(toOAuth).toMatchObject({ auth: 'oauth', hasKey: false, oauthClientId: CLIENT_ID });
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(1);

    const renamed = view((await harness.api(user, 'PATCH', url, { name: 'renamed_a' })).json);
    expect(renamed).toMatchObject({ auth: 'oauth', oauthClientId: CLIENT_ID });
    const newClient = view(
      (await harness.api(user, 'PATCH', url, { oauth: { ...good, clientId: 'other.id' } })).json,
    );
    expect(newClient).toMatchObject({ auth: 'oauth', oauthClientId: 'other.id' });
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(1);

    const toKey = view((await harness.api(user, 'PATCH', url, { apiKey: 'key_three' })).json);
    expect(toKey).toMatchObject({ auth: 'key', hasKey: true, oauthClientId: null });
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(1);

    await harness.api(user, 'PATCH', url, { oauth: good });
    const swapped = view(
      (await harness.api(user, 'PATCH', url, { oauth: null, apiKey: 'key_four' })).json,
    );
    expect(swapped).toMatchObject({ auth: 'key', oauthClientId: null });
    const cleared = view((await harness.api(user, 'PATCH', url, { apiKey: null })).json);
    expect(cleared).toMatchObject({ auth: 'none', hasKey: false, oauthClientId: null });
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(0);

    await harness.api(user, 'PATCH', url, { oauth: good });
    expect((await harness.api(user, 'DELETE', url)).status).toBe(204);
    expect(await Secret.count({ where: { userId: user, kind: 'mcp' } })).toBe(0);
  });
  // High tier (secrets, authorization, an owner's write over a sealed value). Bug caught: the secret
  // not removed, or the refresh token and client ID lost with it, the row not pushed, a stranger or
  // an anonymous caller touching it, a damaged sign-in rewritten, or a secret in an answer or log.
  test('forgets the client secret on request, keeping the client ID and refresh token, for the owner only', async () => {
    logged = [];
    const scene = await setup();
    const url = `${api}/mcp-servers/${scene.server.id}/oauth/client-secret`;
    expect(await test_(scene)).toMatchObject({ ok: true });
    const before = view(
      ((await harness.api(scene.user, 'GET', `${api}/mcp-servers`)).json as Array<unknown>)[0],
    );
    expect(before).toMatchObject({ oauthClientSecretHeld: true, oauthRenewable: true });
    expect(before.testedAt).not.toBeNull();

    const stranger = await harness.newUser();
    expect((await harness.api(stranger, 'DELETE', url)).status).toBe(404);
    expect(
      (await harness.api(scene.user, 'DELETE', `${api}/mcp-servers/999999999/oauth/client-secret`))
        .status,
    ).toBe(404);
    expect((await fetch(`${harness.baseUrl}${url}`, { method: 'DELETE' })).status).toBe(401);
    const untouched = view(
      ((await harness.api(scene.user, 'GET', `${api}/mcp-servers`)).json as Array<unknown>)[0],
    );
    expect(untouched.oauthClientSecretHeld).toBe(true);

    const socket = harness.connect(scene.user);
    try {
      await socket.opened;
      const removed = await harness.api(scene.user, 'DELETE', url);
      expect(removed.status).toBe(200);
      // a save answers the whole row, so the client needs no refetch
      expect(view(removed.json)).toMatchObject({
        id: scene.server.id,
        oauthClientSecretHeld: false,
        testedAt: null,
      });
      const pushed = await socket.next((message) =>
        JSON.stringify(message).includes('"oauthClientSecretHeld":false'),
      );
      expect(JSON.stringify(pushed)).toContain(`"id":${scene.server.id}`);
    } finally {
      socket.close();
    }
    const after = view(
      ((await harness.api(scene.user, 'GET', `${api}/mcp-servers`)).json as Array<unknown>)[0],
    );
    expect(after).toMatchObject({
      auth: 'oauth',
      oauthClientId: CLIENT_ID,
      oauthClientSecretHeld: false,
      oauthRenewable: true,
      testedAt: null,
      testResult: null,
    });
    const { default: McpServer } = await import('../database/models/McpServer');
    const { readMcpKey } = await import('../modules/secrets/store');
    const row = await McpServer.findByPk(scene.server.id);
    expect(JSON.parse(await readMcpKey(scene.user, row?.oauthSecretId ?? 0))).toMatchObject({
      clientSecret: null,
      refreshToken: scene.oauth.currentRefreshToken(),
    });
    // nothing left to forget is no error and writes nothing
    const again = await harness.api(scene.user, 'DELETE', url);
    expect(again.status).toBe(200);
    expect(view(again.json)).toMatchObject({ oauthClientSecretHeld: false });
    expectNoSecret([JSON.stringify(after), ...logged], scene.secrets());

    // a server with no sign-in is the same: nothing to forget
    const plain = await harness.api(scene.user, 'POST', `${api}/mcp-servers`, {
      name: 'plain_a',
      url: FAKE_MCP_URL,
    });
    const plainId = view(plain.json).id;
    expect(
      (await harness.api(scene.user, 'DELETE', `${api}/mcp-servers/${plainId}/oauth/client-secret`))
        .status,
    ).toBe(200);

    // a sign-in the hub cannot read is a 409 that says so, and is left as it is
    const { sequelize } = await import('../database/models');
    const { openMcpSecretIn, replaceValue } = await import('../modules/secrets/store');
    const damaged = await setup();
    await sequelize.transaction(async (transaction) => {
      const damagedRow = await McpServer.findByPk(damaged.server.id, { transaction });
      const { secret } = await openMcpSecretIn(
        transaction,
        damaged.user,
        damagedRow?.oauthSecretId ?? 0,
      );
      await replaceValue(transaction, secret, 'not a sign-in');
    });
    const refused = await harness.api(
      damaged.user,
      'DELETE',
      `${api}/mcp-servers/${damaged.server.id}/oauth/client-secret`,
    );
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.json)).toContain('Connect again');
  });
});
