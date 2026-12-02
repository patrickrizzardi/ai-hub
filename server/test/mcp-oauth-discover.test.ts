import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { McpOAuthDiscoveredSchema } from '../../shared/validation/McpServer';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { FAKE_MCP_URL, startFakeMcpServer } from './fakeMcpServer';
import type { FakeMcpServer } from './fakeMcpServer';
import {
  PROVIDER_AUTHORIZE_URL,
  PROVIDER_TOKEN_URL,
  startFakeConnectProvider,
} from './fakeConnectProvider';
import type { ConnectProviderOptions } from './fakeConnectProvider';

/*
 * POST /api/v1/mcp-oauth/discover (modules/mcp/oauthDiscover.ts, transport/http/mcpOAuth.ts): the
 * preview of a Connect for an address that is not saved yet, through the real HTTP layer against a
 * fake provider at the network boundary. Medium tier (an endpoint that fetches an address a user
 * gives): the answer must be the discovery start runs, and a server that could not be asked must
 * never read as one with no OAuth. Run with the compose stack up: see harness.ts.
 */

const discoverPath = '/api/v1/mcp-oauth/discover';

let harness: Harness;
let remote: typeof import('../modules/mcp/remoteClient');
let mcp: FakeMcpServer;

beforeAll(async () => {
  harness = await startHarness();
  remote = await import('../modules/mcp/remoteClient');
  mcp = startFakeMcpServer('never-issued');
});

afterAll(async () => {
  remote.useRemoteFetch();
  await mcp.stop();
  await harness.stop();
});

const provide = (options: Partial<ConnectProviderOptions>): void => {
  const provider = startFakeConnectProvider({
    presetClient: null,
    publishMetadata: true,
    registration: false,
    shape: 'flat',
    onIssue: () => undefined,
    ...options,
  });
  remote.useRemoteFetch(provider.fetchWith(mcp.fetchTo));
};

describe('OAuth discovery preview', () => {
  // Bug caught: the preview's answer differing from what start finds (so the form promises endpoints
  // start then does not use), a missing registration flag, or scopes lost.
  test('answers what start would find, for a server not saved yet', async () => {
    const user = await harness.newUser();
    provide({ registration: true });
    const withRegistration = await harness.api(user, 'POST', discoverPath, { url: FAKE_MCP_URL });
    expect(withRegistration.status).toBe(200);
    expect(v.parse(McpOAuthDiscoveredSchema, withRegistration.json)).toEqual({
      found: true,
      authorizeUrl: PROVIDER_AUTHORIZE_URL,
      tokenUrl: PROVIDER_TOKEN_URL,
      registrationSupported: true,
      scopesSupported: ['openid', 'drive.readonly'],
    });
    provide({ registration: false });
    const without = await harness.api(user, 'POST', discoverPath, { url: FAKE_MCP_URL });
    expect(without.json).toMatchObject({ found: true, registrationSupported: false });
    expect(await harness.api(user, 'GET', '/api/v1/mcp-servers')).toMatchObject({ json: [] });
  });

  // Bug caught: a server with no OAuth metadata being an error (the owner could then not type the
  // addresses), or a network failure, a 5xx or a timeout reading as "found: false", which tells the
  // owner the server has no OAuth when nothing is known of it.
  test('says found false only when the server answered with no metadata; a failure to ask is an error', async () => {
    const user = await harness.newUser();
    provide({ publishMetadata: false });
    const none = await harness.api(user, 'POST', discoverPath, { url: FAKE_MCP_URL });
    expect(none.status).toBe(200);
    expect(none.json).toEqual({ found: false });

    remote.useRemoteFetch(async () => {
      throw new TypeError('fetch failed');
    });
    const unreachable = await harness.api(user, 'POST', discoverPath, { url: FAKE_MCP_URL });
    expect(unreachable.status).toBe(502);
    expect(unreachable.json).toEqual({
      error: 'Cannot discover: could not reach the server to read its OAuth metadata',
    });

    remote.useRemoteFetch(async () => new Response('boom', { status: 503 }));
    const serverError = await harness.api(user, 'POST', discoverPath, { url: FAKE_MCP_URL });
    expect(serverError.status).toBe(502);
    expect(serverError.json).not.toHaveProperty('found');
  });

  // Bug caught: an address that is not https, or a body with more than the url, reaching the fetch,
  // and the route answering a caller who is not signed in.
  test('takes only an https address, from a signed-in user', async () => {
    const user = await harness.newUser();
    provide({});
    expect(
      (await harness.api(user, 'POST', discoverPath, { url: 'http://x.test/mcp' })).status,
    ).toBe(400);
    expect((await harness.api(user, 'POST', discoverPath, {})).status).toBe(400);
    expect(
      (await harness.api(user, 'POST', discoverPath, { url: FAKE_MCP_URL, extra: 1 })).status,
    ).toBe(400);
    const anonymous = await fetch(`${harness.baseUrl}${discoverPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: FAKE_MCP_URL }),
    });
    expect(anonymous.status).toBe(401);
  });
});
