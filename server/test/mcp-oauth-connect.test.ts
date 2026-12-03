import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as v from 'valibot';
import { McpOAuthStartedSchema, McpServerViewSchema } from '../../shared/validation/McpServer';
import type { McpServerView } from '../../shared/validation/McpServer';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { FAKE_MCP_URL, startFakeMcpServer } from './fakeMcpServer';
import type { FakeMcpServer } from './fakeMcpServer';
import {
  PROVIDER_AUTHORIZE_URL,
  PROVIDER_TOKEN_URL,
  startFakeConnectProvider,
} from './fakeConnectProvider';
import type { ConnectProviderOptions, FakeConnectProvider } from './fakeConnectProvider';

/*
 * The browser sign-in ("Connect") of an MCP server (modules/mcp/oauthConnect.ts, oauthFlows.ts,
 * transport/http/mcpOAuth.ts) through the real HTTP layer and a real database, against a fake
 * provider and a fake MCP server at the network boundary. High tier (secrets, untrusted input, an
 * unauthenticated route): a callback that accepts a forged or replayed state signs the wrong owner
 * in, and a verifier, code or client secret in an answer, a log line or the database is a leak. Run
 * with the compose stack up: see harness.ts.
 */

const api = '/api/v1';
const HUB_HOST = 'hub.test';
const PRESET = { clientId: '1234.5678', clientSecret: 'clientsecret_abcdef0123456789' };

let harness: Harness;
let remote: typeof import('../modules/mcp/remoteClient');
let logged: Array<string> = [];
const started: Array<FakeMcpServer> = [];
let originsBefore: string | undefined = undefined;

beforeAll(async () => {
  harness = await startHarness();
  remote = await import('../modules/mcp/remoteClient');
  // the hub reached over https at hub.test, as it is behind its TLS proxy
  originsBefore = Bun.env['WS_ALLOWED_ORIGINS'];
  Bun.env['WS_ALLOWED_ORIGINS'] = `${originsBefore ?? ''},https://${HUB_HOST}`;
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    spyOn(console, method).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(' '));
    });
  }
});

afterAll(async () => {
  remote.useRemoteFetch();
  if (originsBefore !== undefined) Bun.env['WS_ALLOWED_ORIGINS'] = originsBefore;
  await Promise.all(started.map(async (server) => server.stop()));
  await harness.stop();
});

interface Scene {
  mcp: FakeMcpServer;
  provider: FakeConnectProvider;
  user: number;
  server: McpServerView;
}

type Overrides = Partial<
  Pick<
    ConnectProviderOptions,
    'presetClient' | 'publishMetadata' | 'registration' | 'shape' | 'issuerParameterRequired'
  >
>;

const respond = async (
  response: Response,
): Promise<{ status: number; json: unknown; text: string; location: string | null }> => {
  const text = await response.text();
  return {
    status: response.status,
    json: text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as unknown) : undefined,
    text,
    location: response.headers.get('location'),
  };
};

// A request as the browser makes it at the hub's https name (Host), signed in as `user` or not.
const call = async (
  user: number | null,
  method: string,
  path: string,
  body?: unknown,
  host = HUB_HOST,
): Promise<{ status: number; json: unknown; text: string; location: string | null }> =>
  respond(
    await fetch(`${harness.baseUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        host,
        'content-type': 'application/json',
        ...(user === null ? {} : { 'x-test-user': String(user) }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

const view = (json: unknown): McpServerView => v.parse(McpServerViewSchema, json);

const setup = async (
  overrides: Overrides = {},
  fields: Record<string, unknown> = {},
): Promise<Scene> => {
  const mcp = startFakeMcpServer('never-issued');
  started.push(mcp);
  const provider = startFakeConnectProvider({
    presetClient: PRESET,
    publishMetadata: true,
    registration: false,
    shape: 'flat',
    onIssue: (token) => mcp.acceptOnly(token),
    ...overrides,
  });
  remote.useRemoteFetch(provider.fetchWith(mcp.fetchTo));
  const user = await harness.newUser();
  const created = await call(user, 'POST', `${api}/mcp-servers`, {
    name: `srv_c${crypto.randomUUID().slice(0, 8).replaceAll('-', '')}`,
    url: FAKE_MCP_URL,
    ...fields,
  });
  expect(created.status).toBe(201);
  return { mcp, provider, user, server: view(created.json) };
};

const start = async (
  scene: Scene,
  body: Record<string, unknown> = { clientId: PRESET.clientId, clientSecret: PRESET.clientSecret },
): Promise<string> => {
  const answer = await call(
    scene.user,
    'POST',
    `${api}/mcp-servers/${scene.server.id}/oauth/start`,
    body,
  );
  expect(answer.status).toBe(200);
  return v.parse(McpOAuthStartedSchema, answer.json).authorizeUrl;
};

// The provider's page then the browser's visit to the callback: where the hub sends it on.
const approve = async (scene: Scene, authorizeUrl: string): Promise<string> => {
  const back = new URL(scene.provider.authorize(authorizeUrl));
  const callback = await call(null, 'GET', `${back.pathname}${back.search}`);
  expect(callback.status).toBe(302);
  return callback.location ?? '';
};

const stateOf = async (scene: Scene): Promise<Record<string, unknown>> => {
  const { default: McpServer } = await import('../database/models/McpServer');
  const { readMcpKey } = await import('../modules/secrets/store');
  const row = await McpServer.findByPk(scene.server.id);
  return JSON.parse(await readMcpKey(scene.user, row?.oauthSecretId ?? 0)) as Record<
    string,
    unknown
  >;
};

const testServer = async (scene: Scene): Promise<{ ok: boolean; error?: string }> => {
  const tested = await call(scene.user, 'POST', `${api}/mcp-servers/${scene.server.id}/test`);
  expect(tested.status).toBe(200);
  return tested.json as { ok: boolean; error?: string };
};

const viewOf = async (scene: Scene): Promise<McpServerView> => {
  const listed = await call(scene.user, 'GET', `${api}/mcp-servers`);
  return view((listed.json as Array<unknown>)[0]);
};

const patch = async (scene: Scene, body: Record<string, unknown>): Promise<McpServerView> => {
  const patched = await call(scene.user, 'PATCH', `${api}/mcp-servers/${scene.server.id}`, body);
  expect(patched.status).toBe(200);
  return view(patched.json);
};

const noSecret = (said: Array<string>, secrets: Array<string>): void => {
  const text = said.join('\n');
  for (const secret of secrets) expect(text).not.toContain(secret);
};

describe('Connect', () => {
  // High tier (secrets, untrusted input). Bug caught: the settings not reaching the authorize
  // address (Google's access_type=offline, prompt=consent), PKCE or state missing from it, the code
  // exchanged without the verifier or client secret, tokens not stored, or a secret in an answer,
  // a push or a log line.
  test('signs a server in with the client the owner entered, extra parameters included, and keeps every secret out', async () => {
    logged = [];
    const scene = await setup();
    const settings = {
      scope: 'drive.readonly openid',
      extraParams: { access_type: 'offline', prompt: 'consent' },
      authorizeUrl: null,
      tokenUrl: null,
      registrationUrl: null,
      tokenPath: null,
    };
    expect((await patch(scene, { oauthSettings: settings })).oauthSettings).toEqual(settings);
    const socket = harness.connect(scene.user);
    try {
      await socket.opened;
      const redirectUri = `https://${HUB_HOST}/api/v1/mcp-oauth/callback`;
      const redirectAnswer = await call(scene.user, 'GET', `${api}/mcp-oauth/redirect-uri`);
      expect(redirectAnswer.json).toEqual({ redirectUri });

      const authorizeUrl = await start(scene);
      const address = new URL(authorizeUrl);
      expect(`${address.origin}${address.pathname}`).toBe(PROVIDER_AUTHORIZE_URL);
      expect(Object.fromEntries(address.searchParams)).toMatchObject({
        response_type: 'code',
        client_id: PRESET.clientId,
        redirect_uri: redirectUri,
        scope: 'drive.readonly openid',
        access_type: 'offline',
        prompt: 'consent',
        code_challenge_method: 'S256',
        resource: new URL(FAKE_MCP_URL).origin,
      });
      expect(address.searchParams.get('state')?.length).toBeGreaterThanOrEqual(43);
      expect(
        (await call(scene.user, 'GET', `${api}/mcp-servers/${scene.server.id}/oauth`)).json,
      ).toMatchObject({ connected: false });

      const landed = await approve(scene, authorizeUrl);
      expect(landed).toBe(
        `https://${HUB_HOST}/settings/mcp?oauth=connected&server=${scene.server.id}`,
      );
      const [exchange] = scene.provider.tokenRequests;
      expect(exchange).toMatchObject({
        grantType: 'authorization_code',
        clientId: PRESET.clientId,
        clientSecret: PRESET.clientSecret,
        redirectUri,
      });
      expect(await stateOf(scene)).toMatchObject({
        clientSecret: PRESET.clientSecret,
        refreshToken: expect.stringMatching(/^refresh_1_/) as unknown,
        accessToken: expect.stringMatching(/^access_1_/) as unknown,
      });
      const connected = await viewOf(scene);
      expect(connected).toMatchObject({
        auth: 'oauth',
        oauthClientId: PRESET.clientId,
        oauthConnectResult: { ok: true, reason: null, detail: null },
      });
      // the server's own row reached the owner's other tab
      const pushed = await socket.next((message) =>
        JSON.stringify(message).includes('"oauthConnectResult":{"at"'),
      );
      expect(JSON.stringify(pushed)).toContain(PRESET.clientId);
      expect(await testServer(scene)).toMatchObject({ ok: true });

      // the code is in the framework's access log line of the callback (a spent, single-use value
      // that is useless without the verifier); the verifier, client secret and tokens are nowhere
      const secrets = [
        PRESET.clientSecret,
        ...scene.provider.verifiers(),
        ...scene.mcp.authorizations.flatMap((header) => (header === null ? [] : [header.slice(7)])),
      ];
      noSecret(
        [authorizeUrl, JSON.stringify(socket.received), JSON.stringify(connected), ...logged],
        secrets,
      );

      // clearing the settings and the last Test stores SQL NULL, not a JSON null the checks refuse
      const cleared = await patch(scene, { oauthSettings: null, url: `${FAKE_MCP_URL}/other` });
      expect(cleared).toMatchObject({ oauthSettings: null, testedAt: null, testResult: null });
      const { default: McpServer } = await import('../database/models/McpServer');
      expect(
        await McpServer.count({
          where: { id: scene.server.id, oauthSettings: null, testResult: null },
        }),
      ).toBe(1);
    } finally {
      socket.close();
    }
  });

  // High tier. Bug caught: a server that only offers dynamic registration being unusable, or the
  // registered client sent a secret it does not have, or the registration kept before the code works.
  test('registers a client with a server that offers dynamic registration, when no client ID is entered', async () => {
    const scene = await setup({ presetClient: null, registration: true });
    const authorizeUrl = await start(scene, {});
    expect(scene.provider.registrations).toHaveLength(1);
    expect(scene.provider.registrations[0]).toMatchObject({
      redirect_uris: [`https://${HUB_HOST}/api/v1/mcp-oauth/callback`],
      token_endpoint_auth_method: 'none',
    });
    // nothing is stored until the callback succeeds
    expect(await viewOf(scene)).toMatchObject({ auth: 'none', oauthClientId: null });
    expect(await approve(scene, authorizeUrl)).toContain('oauth=connected');
    expect(scene.provider.tokenRequests[0]).toMatchObject({
      clientId: 'dcr_client',
      clientSecret: null,
    });
    expect(await stateOf(scene)).toMatchObject({ clientSecret: null });
    expect(await testServer(scene)).toMatchObject({ ok: true });

    // no client ID and no registration: a message that says what to enter
    const plain = await setup({ presetClient: null, registration: false });
    const refused = await call(
      plain.user,
      'POST',
      `${api}/mcp-servers/${plain.server.id}/oauth/start`,
      {},
    );
    expect(refused.status).toBe(400);
    expect(refused.text).toContain('offers no dynamic client registration');
  });

  // High tier. Bug caught: a typed Registration URL being ignored when no client ID is entered, so
  // start fails with "offers no dynamic client registration" for a server that does register but does
  // not advertise it, whether the addresses are typed (nothing published) or discovered.
  test('registers through the entered Registration URL when no client ID is entered, with or without published metadata', async () => {
    const registrationUrl = `https://provider.test.invalid/oauth/register`;
    const typed = {
      scope: null,
      extraParams: {},
      authorizeUrl: PROVIDER_AUTHORIZE_URL,
      tokenUrl: PROVIDER_TOKEN_URL,
      registrationUrl,
      tokenPath: null,
    };
    // nothing published: discovery finds nothing, the typed addresses carry the whole Connect
    const typedScene = await setup({ presetClient: null, publishMetadata: false });
    await patch(typedScene, { oauthSettings: typed });
    const typedUrl = await start(typedScene, {});
    expect(typedScene.provider.registrations).toHaveLength(1);
    expect(typedScene.provider.registrations[0]).toMatchObject({
      redirect_uris: [`https://${HUB_HOST}/api/v1/mcp-oauth/callback`],
    });
    expect(new URL(typedUrl).searchParams.get('client_id')).toBe('dcr_client');
    expect(await approve(typedScene, typedUrl)).toContain('oauth=connected');
    expect(typedScene.provider.tokenRequests[0]).toMatchObject({ clientId: 'dcr_client' });
    expect(await testServer(typedScene)).toMatchObject({ ok: true });

    // published metadata that does not advertise registration: the typed address is the one used
    const found = await setup({ presetClient: null, registration: false });
    await patch(found, { oauthSettings: { ...typed, authorizeUrl: null, tokenUrl: null } });
    await start(found, {});
    expect(found.provider.registrations).toHaveLength(1);

    // without the address, the same server has nowhere to register
    const without = await setup({ presetClient: null, publishMetadata: false });
    await patch(without, { oauthSettings: { ...typed, registrationUrl: null } });
    const refused = await call(
      without.user,
      'POST',
      `${api}/mcp-servers/${without.server.id}/oauth/start`,
      {},
    );
    expect(refused.status).toBe(400);
    expect(without.provider.registrations).toHaveLength(0);
  });

  // High tier. Bug caught: Slack's nested token answer failing the exchange, a never-expiring token
  // refused or renewed, and a server that publishes no metadata having no way to renew (the typed
  // token address lost).
  test('connects through typed addresses and a nested token answer, keeping a token that never expires', async () => {
    const scene = await setup({ publishMetadata: false, shape: 'neverExpires' });
    const settings = {
      scope: 'chat:write',
      extraParams: {},
      authorizeUrl: PROVIDER_AUTHORIZE_URL,
      tokenUrl: PROVIDER_TOKEN_URL,
      registrationUrl: null,
      tokenPath: 'authed_user',
    };
    await patch(scene, { oauthSettings: settings });
    const authorizeUrl = await start(scene);
    // without metadata there is no resource indicator
    expect(new URL(authorizeUrl).searchParams.has('resource')).toBe(false);
    // the provider answers {ok, authed_user: {...}}: only the tokenPath makes it a token
    scene.provider.tokenRequests.length = 0;
    expect(await approve(scene, authorizeUrl)).toContain('oauth=connected');
    expect(await stateOf(scene)).toMatchObject({ refreshToken: null, accessExpiresAt: null });
    expect(await testServer(scene)).toMatchObject({ ok: true });
    // once the server refuses it nothing renews it: the message says to Connect again
    scene.mcp.acceptOnly('another-token');
    const refused = await testServer(scene);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('Connect again');

    // a nested answer with a refresh token renews through the typed token address
    const renewing = await setup({ publishMetadata: false, shape: 'nested' }, {});
    await patch(renewing, { oauthSettings: settings });
    expect(await approve(renewing, await start(renewing))).toContain('oauth=connected');
    const { sequelize } = await import('../database/models');
    const { default: McpServer } = await import('../database/models/McpServer');
    const { openMcpSecretIn, replaceValue } = await import('../modules/secrets/store');
    await sequelize.transaction(async (transaction) => {
      const row = await McpServer.findByPk(renewing.server.id, { transaction });
      const { secret, value } = await openMcpSecretIn(
        transaction,
        renewing.user,
        row?.oauthSecretId ?? 0,
      );
      await replaceValue(
        transaction,
        secret,
        JSON.stringify({ ...JSON.parse(value), accessExpiresAt: 1 }),
      );
    });
    renewing.provider.tokenRequests.length = 0;
    expect(await testServer(renewing)).toMatchObject({ ok: true });
    expect(renewing.provider.tokenRequests).toHaveLength(1);
    expect(renewing.provider.tokenRequests[0]).toMatchObject({
      url: PROVIDER_TOKEN_URL,
      grantType: 'refresh_token',
    });
  });

  // High tier (an unauthenticated route that signs an owner in). Bug caught: a state that works
  // twice, works from a stranger, or for a request with no owner; a Connect started from a name the
  // hub is not reached at; an extra parameter that overrides one of the flow's own.
  test('refuses a replayed, unknown or foreign state, a host the hub is not set up for, and an extra parameter that overrides the flow', async () => {
    const scene = await setup({}, { apiKey: 'working-key-123' });
    const startPath = `${api}/mcp-servers/${scene.server.id}/oauth/start`;
    const stranger = await harness.newUser();
    expect((await call(stranger, 'POST', startPath, {})).status).toBe(404);
    expect((await call(null, 'POST', startPath, {})).status).toBe(401);
    const badHost = await call(scene.user, 'POST', startPath, {}, 'evil.test');
    expect(badHost.status).toBe(400);
    expect(badHost.text).toContain('WS_ALLOWED_ORIGINS');
    const override = await call(scene.user, 'PATCH', `${api}/mcp-servers/${scene.server.id}`, {
      oauthSettings: {
        scope: null,
        extraParams: { redirect_uri: 'https://evil.test' },
        authorizeUrl: null,
        tokenUrl: null,
        registrationUrl: null,
        tokenPath: null,
      },
    });
    expect(override.status).toBe(400);

    const unknown = await call(
      null,
      'GET',
      `${api}/mcp-oauth/callback?code=x&state=${'a'.repeat(43)}`,
    );
    expect(unknown.location).toBe(
      `https://${HUB_HOST}/settings/mcp?oauth=failed&reason=state_invalid`,
    );
    expect((await call(null, 'GET', `${api}/mcp-oauth/callback`)).location).toContain(
      'state_invalid',
    );

    const back = new URL(scene.provider.authorize(await start(scene)));
    const callbackPath = `${back.pathname}${back.search}`;
    // the state works for the one call, and the Connect replaces the working key
    expect((await call(null, 'GET', callbackPath)).location).toContain('oauth=connected');
    const exchanges = scene.provider.tokenRequests.length;
    expect((await call(null, 'GET', callbackPath)).location).toContain('reason=state_invalid');
    expect((await call(stranger, 'GET', callbackPath)).location).toContain('reason=state_invalid');
    expect(scene.provider.tokenRequests).toHaveLength(exchanges);
    expect(await viewOf(scene)).toMatchObject({ auth: 'oauth', hasKey: false });
  });

  // High tier (an unauthenticated route that signs an owner in). Bug caught: an answer from the
  // wrong authorization server (RFC 9207 mix-up), or with no `iss` where the provider promises one,
  // being exchanged or stored.
  test('refuses a redirect from another issuer', async () => {
    const withIssuer = async (iss: string | null, strict: boolean): Promise<string> => {
      const scene = await setup({ issuerParameterRequired: strict });
      const back = new URL(scene.provider.authorize(await start(scene)));
      if (iss !== null) back.searchParams.set('iss', iss);
      const landed = await call(null, 'GET', `${back.pathname}${back.search}`);
      // a refused answer is never exchanged and stores no sign-in
      const connected = landed.location?.includes('oauth=connected') === true;
      expect(scene.provider.tokenRequests).toHaveLength(connected ? 1 : 0);
      expect(await viewOf(scene)).toMatchObject({ auth: connected ? 'oauth' : 'none' });
      return landed.location ?? '';
    };
    const failure = `reason=state_invalid&server=`;
    expect(await withIssuer('https://evil.test', false)).toContain(failure);
    expect(await withIssuer(null, true)).toContain(failure);
    // the right issuer is accepted, and so is no issuer from a provider that does not promise one
    expect(await withIssuer('https://provider.test.invalid', true)).toContain('oauth=connected');
    expect(await withIssuer(null, false)).toContain('oauth=connected');
  });

  // High tier. Bug caught: a redirect with no code being exchanged or stored; a server whose address
  // was edited after the Connect began receiving the sign-in that was made for the old address.
  test('refuses a redirect with no code, and a server edited since the Connect began', async () => {
    const empty = await setup();
    // the provider's answer carries no code
    const noCode = new URL(empty.provider.authorize(await start(empty)));
    noCode.searchParams.delete('code');
    const refusedNoCode = await call(null, 'GET', `${noCode.pathname}${noCode.search}`);
    expect(refusedNoCode.location).toContain('oauth=failed&reason=provider_denied');
    expect(empty.provider.tokenRequests).toHaveLength(0);
    expect(await viewOf(empty)).toMatchObject({
      auth: 'none',
      oauthConnectResult: { ok: false, reason: 'provider_denied' },
    });

    // the server's address changed while the owner was at the provider's page
    const moved = await setup();
    const movedBack = new URL(moved.provider.authorize(await start(moved)));
    await patch(moved, { url: `${FAKE_MCP_URL}/other` });
    const refusedMoved = await call(null, 'GET', `${movedBack.pathname}${movedBack.search}`);
    expect(refusedMoved.location).toContain(
      `oauth=failed&reason=server_changed&server=${moved.server.id}`,
    );
    expect(moved.provider.tokenRequests).toHaveLength(0);
    expect(await viewOf(moved)).toMatchObject({
      auth: 'none',
      oauthConnectResult: { ok: false, reason: 'server_changed' },
    });
  });

  // High tier (data shown from a sealed secret). Bug caught: the secret-held, expiry and renewable
  // facts read from the last Connect's result or a stale column instead of the stored sign-in, an
  // expiry that does not follow the stored token, or the sealed values leaking into the view.
  test('shows what the stored sign-in holds: client secret, expiry and whether it renews', async () => {
    const none = await setup();
    expect(await viewOf(none)).toMatchObject({
      oauthClientSecretHeld: false,
      oauthExpiresAt: null,
      oauthRenewable: false,
    });
    expect(await approve(none, await start(none))).toContain('oauth=connected');
    const connected = await viewOf(none);
    expect(connected).toMatchObject({ oauthClientSecretHeld: true, oauthRenewable: true });
    const stored = await stateOf(none);
    expect(connected.oauthExpiresAt).toBe(
      new Date(Number(stored['accessExpiresAt'])).toISOString(),
    );
    expect(JSON.stringify(connected)).not.toContain(PRESET.clientSecret);
    expect(JSON.stringify(connected)).not.toContain(String(stored['refreshToken']));

    // the expiry follows the stored token, not the Connect that wrote it
    const { sequelize } = await import('../database/models');
    const { default: McpServer } = await import('../database/models/McpServer');
    const { openMcpSecretIn, replaceValue } = await import('../modules/secrets/store');
    await sequelize.transaction(async (transaction) => {
      const row = await McpServer.findByPk(none.server.id, { transaction });
      const { secret, value } = await openMcpSecretIn(
        transaction,
        none.user,
        row?.oauthSecretId ?? 0,
      );
      await replaceValue(
        transaction,
        secret,
        JSON.stringify({ ...JSON.parse(value), accessExpiresAt: 1 }),
      );
    });
    expect(await viewOf(none)).toMatchObject({
      oauthExpiresAt: '1970-01-01T00:00:00.001Z',
      oauthRenewable: true,
    });

    // a public client whose token never expires and cannot be renewed
    const public_ = await setup({ presetClient: null, registration: true, shape: 'neverExpires' });
    expect(await approve(public_, await start(public_, {}))).toContain('oauth=connected');
    expect(await viewOf(public_)).toMatchObject({
      auth: 'oauth',
      oauthClientSecretHeld: false,
      oauthExpiresAt: null,
      oauthRenewable: false,
    });

    // a pasted sign-in: secret and refresh token held, no access token cached yet
    const pasted = {
      clientId: 'pasted.id',
      clientSecret: 'pastedsecret',
      refreshToken: 'pastedrt',
    };
    expect(await patch(none, { oauth: pasted })).toMatchObject({
      oauthClientSecretHeld: true,
      oauthExpiresAt: null,
      oauthRenewable: true,
    });
    expect(await patch(none, { oauth: null })).toMatchObject({
      oauthClientSecretHeld: false,
      oauthExpiresAt: null,
      oauthRenewable: false,
    });
  });

  // High tier. Bug caught: oauthConnectResult keeping "connected" after the sign-in it described was
  // removed, replaced by a pasted token or swapped for an API key, so the view showed a wrong state.
  test('drops the last Connect result with the sign-in it was about', async () => {
    const scene = await setup();
    const connect = async (): Promise<void> => {
      expect(await approve(scene, await start(scene))).toContain('oauth=connected');
      expect(await viewOf(scene)).toMatchObject({
        auth: 'oauth',
        oauthConnectResult: { ok: true },
      });
    };
    await connect();
    expect(await patch(scene, { oauth: null })).toMatchObject({
      auth: 'none',
      oauthClientId: null,
      oauthConnectResult: null,
    });
    await connect();
    const pasted = {
      clientId: 'pasted.id',
      clientSecret: 'pastedsecret',
      refreshToken: 'pastedrt',
    };
    expect(await patch(scene, { oauth: pasted })).toMatchObject({
      auth: 'oauth',
      oauthClientId: 'pasted.id',
      oauthConnectResult: null,
    });
    await connect();
    expect(await patch(scene, { apiKey: 'a-new-key-123' })).toMatchObject({
      auth: 'key',
      oauthConnectResult: null,
    });
    // an unrelated edit leaves the result of a sign-in that is still there
    await connect();
    expect(
      await patch(scene, { name: `n${crypto.randomUUID().slice(0, 8).replaceAll('-', '')}` }),
    ).toMatchObject({ auth: 'oauth', oauthConnectResult: { ok: true } });
  });

  // High tier. Bug caught: a Connect that fails (refused on the provider's page, a token that
  // expires with no refresh token, a state past its ten minutes) replacing or clearing the working
  // sign-in, or leaving the other tab with no word of why; a failure's text carrying a secret.
  test('keeps the working sign-in and tells the owner why when a Connect fails', async () => {
    logged = [];
    const scene = await setup({ shape: 'noRefresh' }, { apiKey: 'working-key-123' });
    const socket = harness.connect(scene.user);
    try {
      await socket.opened;
      const sentSecret = PRESET.clientSecret;
      const denied = new URL(
        scene.provider.authorize(await start(scene), {
          error: 'access_denied',
          description: `the user said no ${sentSecret}`,
        }),
      );
      const outcome = await call(null, 'GET', `${denied.pathname}${denied.search}`);
      expect(outcome.location).toContain(
        `oauth=failed&reason=provider_denied&server=${scene.server.id}`,
      );
      const pushed = await socket.next((message) =>
        JSON.stringify(message).includes('provider_denied'),
      );
      expect(JSON.stringify(pushed)).toContain('access_denied');
      expect(await viewOf(scene)).toMatchObject({
        auth: 'key',
        hasKey: true,
        oauthConnectResult: { ok: false, reason: 'provider_denied' },
      });

      // an expiring token with no refresh token would die within hours: refused with the fix named
      const authorizeUrl = await start(scene);
      expect(await approve(scene, authorizeUrl)).toContain('reason=no_refresh_token');
      const failed = await viewOf(scene);
      expect(failed).toMatchObject({
        auth: 'key',
        hasKey: true,
        oauthConnectResult: { reason: 'no_refresh_token' },
      });
      expect(failed.oauthConnectResult?.detail).toContain('access_type=offline');
      expect(await testServer(scene)).toMatchObject({ ok: false });

      // a state past its ten minutes finds nothing, whatever the provider sends
      const { default: McpOAuthFlow } = await import('../database/models/McpOAuthFlow');
      const late = new URL(scene.provider.authorize(await start(scene)));
      await McpOAuthFlow.update(
        { expiresAt: new Date(Date.now() - 1000) },
        { where: { userId: scene.user } },
      );
      expect((await call(null, 'GET', `${late.pathname}${late.search}`)).location).toContain(
        'reason=state_invalid',
      );
      expect(await viewOf(scene)).toMatchObject({ auth: 'key' });
      // the provider echoed the client secret in its description (it is in the callback's URL, which
      // the framework's access log keeps): the hub's own copy of it is scrubbed
      noSecret(
        [JSON.stringify(socket.received), JSON.stringify(failed)],
        [sentSecret, ...scene.provider.verifiers()],
      );
    } finally {
      socket.close();
    }
  });

  // Bug caught: a provider's form-encoded error text ("+" for a space) stored undecoded, so the
  // owner read "The+user+denied+the+request".
  test("stores the provider's error text with its spaces and %-escapes decoded", async () => {
    const scene = await setup({ shape: 'noRefresh' });
    const denied = new URL(
      scene.provider.authorize(await start(scene), {
        error: 'access_denied',
        description: 'The user denied the request: 100% sure + more',
      }),
    );
    expect(denied.search).toContain('error_description=The+user+denied');
    await call(null, 'GET', `${denied.pathname}${denied.search}`);
    expect((await viewOf(scene)).oauthConnectResult).toMatchObject({
      ok: false,
      reason: 'provider_denied',
      detail: 'access_denied: The user denied the request: 100% sure + more',
    });
  });
});
