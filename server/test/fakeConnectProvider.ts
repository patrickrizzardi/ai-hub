import { createHash } from 'node:crypto';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { FAKE_MCP_HOST, FAKE_MCP_URL } from './fakeMcpServer';

/*
 * An OAuth provider for the browser sign-in ("Connect") tests, behind the same network boundary as
 * fakeMcpServer.ts: a fetch (`fetchWith`) that answers the MCP server's protected resource metadata,
 * the authorization server's metadata (with a registration endpoint when `registration` is set, and
 * none at all when `publishMetadata` is false), dynamic client registration, and a token endpoint
 * that takes the authorization code grant (checking the PKCE verifier against the challenge the
 * authorize step saw) and the refresh grant. `authorize` stands for the browser's visit to the
 * provider's page: it checks the authorize address and answers the address the provider sends the
 * browser back to. Every request the hub makes is kept, so a test reads what was sent.
 */

export const PROVIDER_HOST = 'provider.test.invalid';
export const PROVIDER_AUTHORIZE_URL = `https://${PROVIDER_HOST}/oauth/authorize`;
export const PROVIDER_TOKEN_URL = `https://${PROVIDER_HOST}/oauth/token`;

// flat: access_token, refresh_token, expires_in at the top. nested: Slack's user flow, under
// `nestedKey`. noRefresh: an expiring token with no refresh token. neverExpires: neither.
export type TokenShape = 'flat' | 'nested' | 'noRefresh' | 'neverExpires';

export interface ConnectProviderOptions {
  // the client the owner registered in the provider's app; null: only registered clients are known
  presetClient: { clientId: string; clientSecret: string } | null;
  publishMetadata: boolean;
  registration: boolean;
  shape: TokenShape;
  nestedKey?: string;
  // the metadata says the provider sends `iss` back on its redirect (RFC 9207), so the hub must see it
  issuerParameterRequired?: boolean;
  // told every access token issued, so the fake MCP server can accept it
  onIssue: (accessToken: string) => void;
}

export interface TokenRequest {
  url: string;
  grantType: string | null;
  clientId: string | null;
  clientSecret: string | null;
  authorization: string | null;
  code: string | null;
  codeVerifier: string | null;
  redirectUri: string | null;
  refreshToken: string | null;
  resource: string | null;
}

export interface FakeConnectProvider {
  tokenRequests: Array<TokenRequest>;
  registrations: Array<Record<string, unknown>>;
  authorizeRequests: Array<URLSearchParams>;
  // the PKCE verifiers the token endpoint saw
  verifiers: () => Array<string>;
  // the provider's page for an authorize address: the address it sends the browser to
  authorize: (authorizeUrl: string, outcome?: { error: string; description?: string }) => string;
  fetchWith: (next: FetchLike) => FetchLike;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface IssuedCode {
  clientId: string;
  challenge: string;
  redirectUri: string;
}

export const startFakeConnectProvider = (options: ConnectProviderOptions): FakeConnectProvider => {
  const tokenRequests: Array<TokenRequest> = [];
  const registrations: Array<Record<string, unknown>> = [];
  const authorizeRequests: Array<URLSearchParams> = [];
  const codes = new Map<string, IssuedCode>();
  const knownClients = new Set<string>(
    options.presetClient === null ? [] : [options.presetClient.clientId],
  );
  let issued = 0;
  let currentRefreshToken: string | null = null;

  const authorize: FakeConnectProvider['authorize'] = (authorizeUrl, outcome) => {
    const address = new URL(authorizeUrl);
    const { searchParams } = address;
    authorizeRequests.push(searchParams);
    const redirectUri = searchParams.get('redirect_uri') ?? '';
    const clientId = searchParams.get('client_id') ?? '';
    if (!knownClients.has(clientId)) throw new Error(`unknown client ${clientId}`);
    if (searchParams.get('code_challenge_method') !== 'S256') throw new Error('PKCE S256 missing');
    const back = new URL(redirectUri);
    back.searchParams.set('state', searchParams.get('state') ?? '');
    if (outcome !== undefined) {
      back.searchParams.set('error', outcome.error);
      if (outcome.description !== undefined) {
        back.searchParams.set('error_description', outcome.description);
      }
      return back.toString();
    }
    const code = `code_${crypto.randomUUID().replaceAll('-', '')}`;
    codes.set(code, {
      clientId,
      challenge: searchParams.get('code_challenge') ?? '',
      redirectUri,
    });
    back.searchParams.set('code', code);
    return back.toString();
  };

  const tokensBody = (nestable: boolean): Record<string, unknown> => {
    issued += 1;
    const accessToken = `access_${issued}_${crypto.randomUUID().replaceAll('-', '')}`;
    options.onIssue(accessToken);
    currentRefreshToken = `refresh_${issued}_${crypto.randomUUID().replaceAll('-', '')}`;
    const tokens: Record<string, unknown> = { access_token: accessToken, token_type: 'Bearer' };
    if (options.shape !== 'neverExpires') tokens['expires_in'] = 3600;
    if (options.shape === 'flat' || options.shape === 'nested') {
      tokens['refresh_token'] = currentRefreshToken;
    }
    return nestable && options.shape === 'nested'
      ? { ok: true, [options.nestedKey ?? 'authed_user']: tokens }
      : tokens;
  };

  const answerToken = (url: string, init: RequestInit | undefined): Response => {
    const form = new URLSearchParams(init?.body instanceof URLSearchParams ? init.body : '');
    const headers = new Headers(init?.headers);
    const request: TokenRequest = {
      url,
      grantType: form.get('grant_type'),
      clientId: form.get('client_id'),
      clientSecret: form.get('client_secret'),
      authorization: headers.get('authorization'),
      code: form.get('code'),
      codeVerifier: form.get('code_verifier'),
      redirectUri: form.get('redirect_uri'),
      refreshToken: form.get('refresh_token'),
      resource: form.get('resource'),
    };
    tokenRequests.push(request);
    const refuse = (error: string): Response => json({ error }, 400);
    if (request.grantType === 'refresh_token') {
      return request.refreshToken === currentRefreshToken && currentRefreshToken !== null
        ? json(tokensBody(false))
        : refuse('invalid_grant');
    }
    if (request.grantType !== 'authorization_code') return refuse('unsupported_grant_type');
    const grant = codes.get(request.code ?? '');
    codes.delete(request.code ?? '');
    if (grant === undefined) return refuse('invalid_grant');
    const verifierHash = createHash('sha256')
      .update(request.codeVerifier ?? '')
      .digest('base64url');
    if (verifierHash !== grant.challenge || request.redirectUri !== grant.redirectUri) {
      return refuse('invalid_grant');
    }
    if (
      options.presetClient !== null &&
      request.clientId === options.presetClient.clientId &&
      request.clientSecret !== options.presetClient.clientSecret
    ) {
      return refuse('invalid_client');
    }
    return json(tokensBody(true));
  };

  const handle = (input: string | URL, init?: RequestInit): Response | null => {
    const wanted = new URL(String(input));
    if (
      wanted.host === FAKE_MCP_HOST &&
      wanted.pathname.startsWith('/.well-known/oauth-protected-resource')
    ) {
      if (!options.publishMetadata) return new Response(null, { status: 404 });
      return json({
        resource: new URL(FAKE_MCP_URL).origin,
        authorization_servers: [`https://${PROVIDER_HOST}`],
      });
    }
    if (wanted.host !== PROVIDER_HOST) return null;
    if (wanted.pathname.startsWith('/.well-known/')) {
      if (!options.publishMetadata) return new Response(null, { status: 404 });
      return json({
        issuer: `https://${PROVIDER_HOST}`,
        authorization_endpoint: PROVIDER_AUTHORIZE_URL,
        token_endpoint: PROVIDER_TOKEN_URL,
        ...(options.registration
          ? { registration_endpoint: `https://${PROVIDER_HOST}/oauth/register` }
          : {}),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: ['openid', 'drive.readonly'],
        ...(options.issuerParameterRequired === true
          ? { authorization_response_iss_parameter_supported: true }
          : {}),
        token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
      });
    }
    if (wanted.pathname === '/oauth/register' && init?.method === 'POST') {
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >;
      registrations.push(body);
      knownClients.add('dcr_client');
      return json({ ...body, client_id: 'dcr_client' }, 201);
    }
    if (wanted.pathname === '/oauth/token' && init?.method === 'POST') {
      return answerToken(wanted.toString(), init);
    }
    return new Response(null, { status: 404 });
  };

  return {
    tokenRequests,
    registrations,
    authorizeRequests,
    verifiers: () => tokenRequests.flatMap((request) => request.codeVerifier ?? []),
    authorize,
    fetchWith: (next) => async (input, init) => handle(String(input), init) ?? next(input, init),
  };
};
