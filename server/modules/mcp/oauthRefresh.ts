import { refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { findEndpoints, metadataOf, tokenOnlyEndpoints } from './oauthEndpoints';
import type { EndpointsOutcome } from './oauthEndpoints';
import { describeFailure } from './remoteClient';
import { remoteFetchOverride } from './remoteFetch';

/*
 * One OAuth refresh-token exchange against a remote MCP server's authorization server: the network
 * half of bearerToken.ts. The token endpoint is found through the server's own OAuth metadata with
 * the MCP SDK's discovery (RFC 9728 protected resource, then RFC 8414 authorization server) and the
 * exchange is the SDK's refreshAuthorization, which sends the client secret in the POST body or a
 * Basic header as the metadata says (Slack: client_secret_post). It stores nothing: the caller
 * saves what comes back. Failures are values (`{ ok: false, error }`), the text scrubbed of the
 * client secret and refresh token.
 *
 * Why an adapter around fetch: Slack's token endpoint answers a refused refresh with HTTP 200 and
 * `{"ok":false,"error":"invalid_refresh_token"}`, where the SDK reads only a 4xx OAuth error body.
 * The adapter turns that into the 400 the SDK understands, and keeps the error code, which the SDK
 * drops for codes it does not know, so the message can name it.
 */

export const REFRESH_TIMEOUT_MS = 15_000;
const MAX_CODE_CHARS = 64;
const MAX_DESCRIPTION_CHARS = 120;

// The token endpoint's codes for a refresh token that is no use any more.
const SIGN_IN_GONE_CODES = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_revoked',
  'token_expired',
  'refresh_token_expired',
]);
export const CLIENT_REFUSED_CODES = new Set([
  'invalid_client',
  'unauthorized_client',
  'bad_client_secret',
  'invalid_client_id',
]);

export interface RefreshRequest {
  // the MCP server's own address: discovery starts from it
  serverUrl: string;
  clientId: string;
  // null: a public client, which sends no secret
  clientSecret: string | null;
  refreshToken: string;
  // the token endpoint the owner typed (oauthSettings.tokenUrl); null: found through the metadata
  tokenUrl: string | null;
}

export interface FreshTokens {
  accessToken: string;
  // the server's new refresh token when it rotated it, else the one sent
  refreshToken: string;
  // epoch milliseconds the access token stops working, null when the server did not say
  accessExpiresAt: number | null;
}

export type RefreshOutcome = { ok: true; tokens: FreshTokens } | { ok: false; error: string };

export interface Refusal {
  code: string;
  description: string | null;
}

const refusalOf = (body: unknown): Refusal | null => {
  if (typeof body !== 'object' || body === null) return null;
  const { ok, error, error_description: description } = body as Record<string, unknown>;
  if (typeof error !== 'string' || (ok !== undefined && ok !== false)) return null;
  return { code: error, description: typeof description === 'string' ? description : null };
};

// A fetch that sees a POST's answer for a refusal (an OAuth error body, or Slack's 200 with
// ok:false), notes it, and hands the SDK a 400 in its place when the server called it a 200.
export const watchingRefusals =
  (base: FetchLike, noteRefusal: (refusal: Refusal) => void): FetchLike =>
  async (input, init) => {
    const response = await base(input, {
      ...init,
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
    if (init?.method !== 'POST') return response;
    let body: unknown = undefined;
    try {
      body = await response.clone().json();
    } catch {
      return response;
    }
    const refusal = refusalOf(body);
    if (refusal === null) return response;
    noteRefusal(refusal);
    if (!response.ok) return response;
    return new Response(JSON.stringify({ error: refusal.code }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  };

export const tidyCode = (code: string): string =>
  /^[A-Za-z0-9_.:-]+$/.test(code) && code.length <= MAX_CODE_CHARS ? code : 'error';

export const refusalMessage = (refusal: Refusal, secrets: Array<string>): string => {
  const code = tidyCode(refusal.code);
  if (SIGN_IN_GONE_CODES.has(code)) {
    return `sign-in expired or revoked (${code}): run the OAuth sign-in again and paste a new refresh token`;
  }
  if (CLIENT_REFUSED_CODES.has(code)) {
    return `the OAuth client ID or secret was refused (${code}): check them and save the sign-in again`;
  }
  const why =
    refusal.description === null || refusal.description === ''
      ? ''
      : `: ${describeFailure(refusal.description, secrets).slice(0, MAX_DESCRIPTION_CHARS)}`;
  return `the OAuth token endpoint refused the refresh (${code})${why}`;
};

// The token endpoint the renewal posts to: the typed one, else the server's own metadata.
const endpointsFor = async (
  request: RefreshRequest,
  fetchFn: FetchLike,
): Promise<EndpointsOutcome> =>
  request.tokenUrl === null
    ? findEndpoints(
        request.serverUrl,
        { authorizeUrl: null, tokenUrl: null, registrationUrl: null },
        fetchFn,
      )
    : { ok: true, endpoints: tokenOnlyEndpoints(request.tokenUrl) };

/*
 * Exchanges the refresh token for a fresh access token. Two to four requests (protected resource
 * metadata, authorization server metadata, the token POST), each cut off at REFRESH_TIMEOUT_MS. The
 * exchange is never tied to a turn's cancel: a request abandoned after the server rotated the refresh
 * token would lose the new one, and with it the link.
 */
export const requestFreshTokens = async (request: RefreshRequest): Promise<RefreshOutcome> => {
  const secrets = [
    request.refreshToken,
    ...(request.clientSecret === null ? [] : [request.clientSecret]),
  ];
  const noted: { refusal: Refusal | null } = { refusal: null };
  const fetchFn = watchingRefusals(remoteFetchOverride() ?? fetch, (seen) => {
    noted.refusal = seen;
  });
  try {
    const found = await endpointsFor(request, fetchFn);
    if (!found.ok) return found;
    const { endpoints } = found;
    if (!endpoints.tokenEndpoint.startsWith('https://')) {
      return { ok: false, error: 'the server named a token endpoint that is not an https address' };
    }
    const tokens = await refreshAuthorization(endpoints.authorizationServerUrl, {
      metadata: metadataOf(endpoints),
      clientInformation:
        request.clientSecret === null
          ? { client_id: request.clientId }
          : { client_id: request.clientId, client_secret: request.clientSecret },
      refreshToken: request.refreshToken,
      fetchFn,
    });
    return {
      ok: true,
      tokens: {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? request.refreshToken,
        accessExpiresAt:
          tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000,
      },
    };
  } catch (error) {
    if (noted.refusal !== null) {
      return { ok: false, error: refusalMessage(noted.refusal, secrets) };
    }
    return {
      ok: false,
      error: `could not refresh the OAuth access token: ${describeFailure(error, secrets)}`,
    };
  }
};
