import { discoverOAuthServerInfo } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { describeFailure } from './remoteClient';

/*
 * Where an MCP server's OAuth endpoints are, for the browser sign-in (oauthConnect.ts) and the
 * renewal (oauthRefresh.ts): the addresses the owner typed when the server publishes no metadata,
 * else the server's own metadata, found with the MCP SDK's discovery (RFC 9728 protected resource,
 * then RFC 8414, then OIDC discovery). Typed addresses win and skip discovery altogether. Failures
 * are values with a message that says what to type.
 */

export interface TypedEndpoints {
  authorizeUrl: string | null;
  tokenUrl: string | null;
  registrationUrl: string | null;
}

export interface OAuthEndpoints {
  // the authorization server's base address: the SDK's calls start from it
  authorizationServerUrl: string;
  authorizeEndpoint: string;
  tokenEndpoint: string;
  // null: the server does not offer dynamic client registration
  registrationEndpoint: string | null;
  issuer: string | null;
  // RFC 9207: the provider says its authorization answers carry `iss`, which must then be checked
  requiresIssuerParameter: boolean;
  // the resource indicator (RFC 8707) to send: the MCP server's address, null for typed endpoints
  resource: string | null;
  // what the server's metadata lists; undefined: it does not say
  pkceMethods: Array<string> | undefined;
  tokenAuthMethods: Array<string> | undefined;
}

export type EndpointsOutcome =
  { ok: true; endpoints: OAuthEndpoints } | { ok: false; error: string };

const NO_METADATA =
  'the server publishes no OAuth metadata. Enter its authorize and token addresses (and a registration address if it has dynamic client registration).';

const isHttps = (address: string): boolean =>
  URL.canParse(address) && address.startsWith('https://');

const typedEndpoints = (
  typed: TypedEndpoints & { authorizeUrl: string; tokenUrl: string },
): OAuthEndpoints => ({
  authorizationServerUrl: new URL(typed.tokenUrl).origin,
  authorizeEndpoint: typed.authorizeUrl,
  tokenEndpoint: typed.tokenUrl,
  registrationEndpoint: typed.registrationUrl,
  issuer: null,
  requiresIssuerParameter: false,
  resource: null,
  pkceMethods: undefined,
  tokenAuthMethods: undefined,
});

/*
 * The endpoints a renewal needs when the owner typed the token address: only the token endpoint is
 * used by a refresh, and the authorize endpoint is set to the same address because the SDK's metadata
 * type requires one.
 */
export const tokenOnlyEndpoints = (tokenUrl: string): OAuthEndpoints =>
  typedEndpoints({ authorizeUrl: tokenUrl, tokenUrl, registrationUrl: null });

/*
 * The endpoints for `serverUrl`. Up to four requests, each through `fetchFn`, when nothing is typed.
 * Every address returned is https: the code and the tokens only ever travel over it.
 */
export const findEndpoints = async (
  serverUrl: string,
  typed: TypedEndpoints,
  fetchFn: FetchLike,
): Promise<EndpointsOutcome> => {
  if (typed.authorizeUrl !== null && typed.tokenUrl !== null) {
    return {
      ok: true,
      endpoints: typedEndpoints({
        ...typed,
        authorizeUrl: typed.authorizeUrl,
        tokenUrl: typed.tokenUrl,
      }),
    };
  }
  try {
    const found = await discoverOAuthServerInfo(serverUrl, { fetchFn });
    const metadata = found.authorizationServerMetadata;
    if (metadata === undefined) return { ok: false, error: NO_METADATA };
    const addresses = [metadata.authorization_endpoint, metadata.token_endpoint];
    if (metadata.registration_endpoint !== undefined) {
      addresses.push(metadata.registration_endpoint);
    }
    if (!addresses.every(isHttps)) {
      return {
        ok: false,
        error: 'the server named an OAuth endpoint that is not an https address',
      };
    }
    const flags: Record<string, unknown> = metadata;
    return {
      ok: true,
      endpoints: {
        authorizationServerUrl: found.authorizationServerUrl,
        authorizeEndpoint: metadata.authorization_endpoint,
        tokenEndpoint: metadata.token_endpoint,
        registrationEndpoint: typed.registrationUrl ?? metadata.registration_endpoint ?? null,
        issuer: metadata.issuer,
        requiresIssuerParameter: flags['authorization_response_iss_parameter_supported'] === true,
        resource: found.resourceMetadata === undefined ? null : found.resourceMetadata.resource,
        pkceMethods: metadata.code_challenge_methods_supported,
        tokenAuthMethods: metadata.token_endpoint_auth_methods_supported,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: `could not read the server's OAuth metadata: ${describeFailure(error, [])}`,
    };
  }
};

// The metadata object the SDK's token and registration calls read, from endpoints already found.
export const metadataOf = (endpoints: OAuthEndpoints): OAuthMetadata => ({
  issuer: endpoints.issuer ?? endpoints.authorizationServerUrl,
  authorization_endpoint: endpoints.authorizeEndpoint,
  token_endpoint: endpoints.tokenEndpoint,
  ...(endpoints.registrationEndpoint === null
    ? {}
    : { registration_endpoint: endpoints.registrationEndpoint }),
  response_types_supported: ['code'],
  ...(endpoints.tokenAuthMethods === undefined
    ? {}
    : { token_endpoint_auth_methods_supported: endpoints.tokenAuthMethods }),
  ...(endpoints.pkceMethods === undefined
    ? {}
    : { code_challenge_methods_supported: endpoints.pkceMethods }),
});
