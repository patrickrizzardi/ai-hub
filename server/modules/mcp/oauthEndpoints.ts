import { discoverOAuthServerInfo } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AddressRefusedError, literalAddressRefusal } from './guardedFetch';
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
  // the scopes the server says it offers (its metadata, else the protected resource's); empty: it does not say
  scopesSupported: Array<string>;
}

/*
 * Why no endpoints were found, for a caller that tells them apart: 'none' the server answered and
 * publishes no OAuth metadata; 'failed' the server could not be asked or answered with something
 * unreadable (network failure, timeout, 5xx, invalid metadata), so nothing can be said of its
 * metadata; 'unusable' an address the hub will not use: one the metadata names that is not https,
 * or any address that is the hub host's own loopback or link-local (guardedFetch.ts).
 */
export type EndpointsFailure = 'none' | 'failed' | 'unusable';

export type EndpointsOutcome =
  { ok: true; endpoints: OAuthEndpoints } | { ok: false; error: string; reason: EndpointsFailure };

const NO_METADATA =
  'the server publishes no OAuth metadata. Enter its authorize and token addresses (and a registration address if it has dynamic client registration).';

const refused = (refusal: string): EndpointsOutcome => ({
  ok: false,
  error: `refused: ${refusal}`,
  reason: 'unusable',
});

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
  scopesSupported: [],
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
  const fetched = [serverUrl, typed.tokenUrl, typed.registrationUrl];
  for (const address of fetched) {
    const refusal = address === null ? null : literalAddressRefusal(address);
    if (refusal !== null) return refused(refusal);
  }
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
  // the SDK reads a request that failed at the network as "nothing there" and moves on, so what it
  // finds is only known to be absent when no request failed
  const watch: { requestFailed: boolean; refusal: string | null } = {
    requestFailed: false,
    refusal: null,
  };
  const watchedFetch: FetchLike = async (input, init) => {
    try {
      return await fetchFn(input, init);
    } catch (error) {
      watch.requestFailed = true;
      if (error instanceof AddressRefusedError) watch.refusal = error.message;
      throw error;
    }
  };
  try {
    const found = await discoverOAuthServerInfo(serverUrl, { fetchFn: watchedFetch });
    if (watch.refusal !== null) return refused(watch.refusal);
    const metadata = found.authorizationServerMetadata;
    if (metadata === undefined) {
      return watch.requestFailed
        ? {
            ok: false,
            error: 'could not reach the server to read its OAuth metadata',
            reason: 'failed',
          }
        : { ok: false, error: NO_METADATA, reason: 'none' };
    }
    const addresses = [metadata.authorization_endpoint, metadata.token_endpoint];
    if (metadata.registration_endpoint !== undefined) {
      addresses.push(metadata.registration_endpoint);
    }
    if (!addresses.every(isHttps)) {
      return {
        ok: false,
        error: 'the server named an OAuth endpoint that is not an https address',
        reason: 'unusable',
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
        scopesSupported:
          metadata.scopes_supported ?? found.resourceMetadata?.scopes_supported ?? [],
      },
    };
  } catch (error) {
    if (watch.refusal !== null) return refused(watch.refusal);
    return {
      ok: false,
      error: `could not read the server's OAuth metadata: ${describeFailure(error, [])}`,
      reason: 'failed',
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
