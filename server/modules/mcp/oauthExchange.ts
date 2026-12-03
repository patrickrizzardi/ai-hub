import { createHash, randomBytes } from 'node:crypto';
import { exchangeAuthorization, registerClient } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpOAuthSettings } from '../../../shared/validation/McpServer';
import { metadataOf } from './oauthEndpoints';
import type { OAuthEndpoints } from './oauthEndpoints';
import type { FlowSecrets } from './oauthFlows';
import {
  CLIENT_REFUSED_CODES,
  REFRESH_TIMEOUT_MS,
  tidyCode,
  watchingRefusals,
} from './oauthRefresh';
import type { Refusal } from './oauthRefresh';
import { describeFailure } from './remoteClient';
import { remoteFetchOverride } from './remoteFetch';

/*
 * The network half of a browser sign-in (oauthConnect.ts): registering a client with the server
 * (RFC 7591), the authorize address with its PKCE challenge, and the exchange of the code for tokens
 * (RFC 6749 4.1.3 with RFC 7636). Nothing here stores anything. Failures are values, their text
 * scrubbed of the client secret, the code and the verifier; the fetch is the one every request toward
 * a remote MCP server uses (remoteFetch.ts), so tests answer at the network boundary.
 *
 * The exchange uses the same adapter as a renewal (oauthRefresh.ts watchingRefusals: Slack's 200
 * `{ok:false}` is turned into the 400 the SDK reads), and one more: when the provider nests the
 * tokens in its answer (Slack's user flow puts them under `authed_user`), the owner's `tokenPath`
 * names the object and the SDK is handed that object in place of the answer. A renewal's answer is
 * not nested (Slack's token rotation docs show access_token, refresh_token and expires_in at the top
 * level of the refresh answer for user tokens), so a renewal needs no path.
 */

const CLIENT_NAME = 'AI Hub';
const MAX_DETAIL_CHARS = 200;

export interface Client {
  clientId: string;
  // null: a public client
  clientSecret: string | null;
  // the method the server named when it registered the client, null when the owner supplied it
  tokenAuthMethod: string | null;
}

export type ClientOutcome = { ok: true; client: Client } | { ok: false; error: string };

export interface Pkce {
  verifier: string;
  challenge: string;
}

// A fresh PKCE verifier (32 random bytes, 43 characters) and its S256 challenge (RFC 7636).
export const newPkce = (): Pkce => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

const rawFetch = (): FetchLike => remoteFetchOverride() ?? fetch;

// The fetch for the requests that start a Connect (discovery, registration): each cut off at REFRESH_TIMEOUT_MS.
export const connectFetch = (): FetchLike => {
  const base = rawFetch();
  return async (input, init) =>
    base(input, { ...init, signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) });
};

/*
 * A client registered with the server's registration endpoint: a public client unless the server
 * answers with a secret, which is kept (it is a secret like any other, sealed by the caller).
 */
export const registerWithServer = async (
  endpoints: OAuthEndpoints,
  redirectUri: string,
  scope: string | null,
): Promise<ClientOutcome> => {
  try {
    const registered = await registerClient(endpoints.authorizationServerUrl, {
      metadata: metadataOf(endpoints),
      clientMetadata: {
        client_name: CLIENT_NAME,
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      ...(scope === null ? {} : { scope }),
      fetchFn: connectFetch(),
    });
    return {
      ok: true,
      client: {
        clientId: registered.client_id,
        clientSecret: registered.client_secret ?? null,
        tokenAuthMethod: registered.token_endpoint_auth_method ?? null,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: `the server refused to register the hub as a client: ${describeFailure(error, [])}`,
    };
  }
};

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
  settings: McpOAuthSettings;
}

// The provider's page for this sign-in. The extra parameters never name one the flow sets itself (the
// settings' own schema refuses those), so they can add to the address and not change what it asks.
export const authorizeUrlOf = (endpoints: OAuthEndpoints, request: AuthorizeRequest): string => {
  const address = new URL(endpoints.authorizeEndpoint);
  const { searchParams } = address;
  searchParams.set('response_type', 'code');
  searchParams.set('client_id', request.clientId);
  searchParams.set('redirect_uri', request.redirectUri);
  searchParams.set('state', request.state);
  searchParams.set('code_challenge', request.challenge);
  searchParams.set('code_challenge_method', 'S256');
  if (request.settings.scope !== null) searchParams.set('scope', request.settings.scope);
  if (endpoints.resource !== null) searchParams.set('resource', endpoints.resource);
  for (const [name, value] of Object.entries(request.settings.extraParams)) {
    searchParams.set(name, value);
  }
  return address.toString();
};

export interface ConnectTokens {
  accessToken: string;
  // null: the provider gave none (only valid with no expiry: a token that never runs out)
  refreshToken: string | null;
  // epoch milliseconds, null when the provider gave no expiry
  accessExpiresAt: number | null;
}

export type ExchangeOutcome =
  | { ok: true; tokens: ConnectTokens }
  | { ok: false; reason: 'token_refused' | 'no_refresh_token'; detail: string };

const NO_REFRESH_DETAIL =
  'the provider gave a token that expires but no refresh token. Ask for offline access: Google needs access_type=offline and prompt=consent in the extra parameters, others the offline_access scope';

const objectAt = (body: unknown, path: string): Record<string, unknown> | null => {
  let current: unknown = body;
  for (const key of path.split('.')) {
    if (typeof current !== 'object' || current === null) return null;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'object' && current !== null && !Array.isArray(current)
    ? (current as Record<string, unknown>)
    : null;
};

// Hands the SDK the object at `tokenPath` of the token endpoint's answer, as the answer.
const unwrappingTokens =
  (
    base: FetchLike,
    tokenEndpoint: string,
    tokenPath: string | null,
    noteMissing: () => void,
  ): FetchLike =>
  async (input, init) => {
    const response = await base(input, init);
    if (
      tokenPath === null ||
      init?.method !== 'POST' ||
      new URL(String(input)).href !== new URL(tokenEndpoint).href
    ) {
      return response;
    }
    if (!response.ok) return response;
    let body: unknown = undefined;
    try {
      body = await response.clone().json();
    } catch {
      return response;
    }
    const nested = objectAt(body, tokenPath);
    if (nested === null) {
      noteMissing();
      return response;
    }
    return new Response(JSON.stringify({ token_type: 'Bearer', ...nested }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

const refusalDetail = (refusal: Refusal, secrets: Array<string>): string => {
  const code = tidyCode(refusal.code);
  if (CLIENT_REFUSED_CODES.has(code)) {
    return `the client ID or secret was refused (${code}). Check them and Connect again`;
  }
  const why =
    refusal.description === null || refusal.description === ''
      ? ''
      : `: ${describeFailure(refusal.description, secrets)}`;
  return `the token endpoint refused the code (${code})${why}`;
};

const failureDetail = (
  noted: { refusal: Refusal | null; pathMissing: boolean },
  tokenPath: string | null,
  error: unknown,
  secrets: Array<string>,
): string => {
  if (noted.refusal !== null) return refusalDetail(noted.refusal, secrets);
  if (noted.pathMissing) {
    return `the token answer has no object at "${tokenPath ?? ''}" (the token path)`;
  }
  return `could not exchange the code: ${describeFailure(error, secrets)}`;
};

const secretsOf = (flow: FlowSecrets, code: string): Array<string> => [
  flow.codeVerifier,
  code,
  ...(flow.clientSecret === null ? [] : [flow.clientSecret]),
];

/*
 * Exchanges the code for tokens at the flow's token endpoint: one POST, cut off at
 * REFRESH_TIMEOUT_MS. Rules for what comes back: an access token with a refresh token is a normal
 * sign-in; one with an expiry and no refresh token is refused (it would end within hours with no way
 * to renew); one with neither is a token that never expires and is kept as it is.
 */
export const exchangeCode = async (flow: FlowSecrets, code: string): Promise<ExchangeOutcome> => {
  const secrets = secretsOf(flow, code);
  const noted: { refusal: Refusal | null; pathMissing: boolean } = {
    refusal: null,
    pathMissing: false,
  };
  const watched = watchingRefusals(rawFetch(), (seen) => {
    noted.refusal = seen;
  });
  const fetchFn = unwrappingTokens(watched, flow.tokenEndpoint, flow.settings.tokenPath, () => {
    noted.pathMissing = true;
  });
  const endpoints: OAuthEndpoints = {
    authorizationServerUrl: flow.authorizationServerUrl,
    authorizeEndpoint: flow.tokenEndpoint,
    tokenEndpoint: flow.tokenEndpoint,
    registrationEndpoint: null,
    issuer: flow.issuer,
    requiresIssuerParameter: flow.requiresIssuerParameter,
    resource: flow.resource,
    pkceMethods: undefined,
    tokenAuthMethods: flow.tokenAuthMethods,
    scopesSupported: [],
  };
  try {
    const tokens = await exchangeAuthorization(flow.authorizationServerUrl, {
      metadata: metadataOf(endpoints),
      clientInformation: {
        client_id: flow.clientId,
        ...(flow.clientSecret === null ? {} : { client_secret: flow.clientSecret }),
        ...(flow.tokenAuthMethod === null
          ? {}
          : { token_endpoint_auth_method: flow.tokenAuthMethod }),
      },
      authorizationCode: code,
      codeVerifier: flow.codeVerifier,
      redirectUri: flow.redirectUri,
      ...(flow.resource === null ? {} : { resource: flow.resource }),
      fetchFn,
    });
    const hasRefresh = tokens.refresh_token !== undefined && tokens.refresh_token !== '';
    if (!hasRefresh && tokens.expires_in !== undefined) {
      return { ok: false, reason: 'no_refresh_token', detail: NO_REFRESH_DETAIL };
    }
    return {
      ok: true,
      tokens: {
        accessToken: tokens.access_token,
        refreshToken: hasRefresh ? (tokens.refresh_token ?? null) : null,
        accessExpiresAt:
          tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000,
      },
    };
  } catch (error) {
    const detail = failureDetail(noted, flow.settings.tokenPath, error, secrets);
    return { ok: false, reason: 'token_refused', detail: detail.slice(0, MAX_DETAIL_CHARS) };
  }
};
