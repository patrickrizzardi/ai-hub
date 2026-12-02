import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { FAKE_MCP_HOST, FAKE_MCP_URL } from './fakeMcpServer';

/*
 * An OAuth authorization server for tests, behind the same network boundary as fakeMcpServer.ts: a
 * fetch (`handle`) that answers the MCP server's protected resource metadata, the authorization
 * server's metadata and its token endpoint, the way Slack does it: the client secret in the POST
 * body, a refresh token that rotates on every use (the old one dies at once), and, in slack mode,
 * a refused refresh answered as HTTP 200 `{ ok: false, error }`. Every token request is kept in
 * `tokenRequests` so a test can count the calls and read what was sent.
 */

export const FAKE_AUTH_HOST = 'auth.test.invalid';
export const FAKE_TOKEN_URL = `https://${FAKE_AUTH_HOST}/oauth/token`;

export interface FakeOAuthOptions {
  clientId: string;
  clientSecret: string;
  // the refresh token the owner pasted; each refresh replaces it
  refreshToken: string;
  // seconds the access tokens live
  expiresIn: number;
  // a refused refresh as Slack answers it (200 and ok:false) instead of a 400 OAuth error body
  slackStyle?: boolean;
  // how long the token endpoint takes, so concurrent callers overlap
  delayMs?: number;
  // told every access token issued, so the fake MCP server can accept it
  onIssue: (accessToken: string) => void;
}

export interface TokenRequest {
  clientId: string | null;
  clientSecret: string | null;
  refreshToken: string | null;
  grantType: string | null;
  authorization: string | null;
}

export interface FakeOAuth {
  tokenRequests: Array<TokenRequest>;
  // the refresh token the endpoint accepts now
  currentRefreshToken: () => string;
  // the endpoint refuses every refresh from now on with this OAuth error code
  refuseWith: (code: string, description?: string) => void;
  // answers a request for one of the fake's addresses, null for any other
  handle: (input: string | URL, init?: RequestInit) => Promise<Response | null>;
  // a fetch: the fake's addresses answered here, the rest passed on
  fetchWith: (next: FetchLike) => FetchLike;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const startFakeOAuth = (options: FakeOAuthOptions): FakeOAuth => {
  const tokenRequests: Array<TokenRequest> = [];
  let { refreshToken } = options;
  let issued = 0;
  let refusal: { code: string; description: string | undefined } | null = null;

  const answerToken = async (init: RequestInit | undefined): Promise<Response> => {
    const form = new URLSearchParams(init?.body instanceof URLSearchParams ? init.body : '');
    const headers = new Headers(init?.headers);
    tokenRequests.push({
      clientId: form.get('client_id'),
      clientSecret: form.get('client_secret'),
      refreshToken: form.get('refresh_token'),
      grantType: form.get('grant_type'),
      authorization: headers.get('authorization'),
    });
    if (options.delayMs !== undefined) await Bun.sleep(options.delayMs);
    const refuse = (code: string, description?: string): Response =>
      options.slackStyle === true
        ? json({ ok: false, error: code })
        : json(
            {
              error: code,
              ...(description === undefined ? {} : { error_description: description }),
            },
            400,
          );
    if (refusal !== null) return refuse(refusal.code, refusal.description);
    if (
      form.get('grant_type') !== 'refresh_token' ||
      form.get('client_id') !== options.clientId ||
      form.get('client_secret') !== options.clientSecret
    ) {
      return refuse('invalid_client');
    }
    if (form.get('refresh_token') !== refreshToken) {
      return refuse(options.slackStyle === true ? 'invalid_refresh_token' : 'invalid_grant');
    }
    issued += 1;
    const accessToken = `access_${issued}_${crypto.randomUUID().replaceAll('-', '')}`;
    refreshToken = `refresh_${issued}_${crypto.randomUUID().replaceAll('-', '')}`;
    options.onIssue(accessToken);
    return json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: options.expiresIn,
      refresh_token: refreshToken,
    });
  };

  const handle: FakeOAuth['handle'] = async (input, init) => {
    const wanted = new URL(String(input));
    if (
      wanted.host === FAKE_MCP_HOST &&
      wanted.pathname.startsWith('/.well-known/oauth-protected-resource')
    ) {
      return json({
        resource: new URL(FAKE_MCP_URL).origin,
        authorization_servers: [`https://${FAKE_AUTH_HOST}`],
      });
    }
    if (wanted.host !== FAKE_AUTH_HOST) return null;
    if (wanted.pathname.startsWith('/.well-known/')) {
      return json({
        issuer: `https://${FAKE_AUTH_HOST}`,
        authorization_endpoint: `https://${FAKE_AUTH_HOST}/oauth/authorize`,
        token_endpoint: FAKE_TOKEN_URL,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
      });
    }
    if (wanted.pathname === '/oauth/token' && init?.method === 'POST') return answerToken(init);
    return new Response(null, { status: 404 });
  };

  return {
    tokenRequests,
    currentRefreshToken: () => refreshToken,
    refuseWith: (code, description) => {
      refusal = { code, description };
    },
    handle,
    fetchWith: (next) => async (input, init) =>
      (await handle(String(input), init)) ?? next(input, init),
  };
};
