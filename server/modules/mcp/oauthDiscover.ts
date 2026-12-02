import * as v from 'valibot';
import { McpOAuthDiscoverSchema } from '../../../shared/validation/McpServer';
import type { McpOAuthDiscovered } from '../../../shared/validation/McpServer';
import { McpConnectError } from './errors';
import { findEndpoints } from './oauthEndpoints';
import { connectFetch } from './oauthExchange';

/*
 * The preview of a Connect before a server is saved: what the OAuth discovery start uses
 * (oauthEndpoints.ts findEndpoints, with nothing typed) finds for an MCP server's address, so the
 * form can show the endpoints, whether a client can register itself and the scopes on offer.
 * Stores nothing and sends no credential. Up to four requests, each cut off at 15 s.
 *
 * A server that answers and publishes no OAuth metadata is `{ found: false }`. A server that cannot
 * be asked (network failure, timeout, a 5xx, metadata that does not parse) is a 502 'unreachable',
 * and metadata that names a non-https address is a 400: neither is a "found: false", because nothing
 * is known of the server's metadata, or it cannot be used.
 */
export const discoverOAuth = async (input: unknown): Promise<McpOAuthDiscovered> => {
  const { url } = v.parse(McpOAuthDiscoverSchema, input);
  const found = await findEndpoints(
    url,
    { authorizeUrl: null, tokenUrl: null, registrationUrl: null },
    connectFetch(),
  );
  if (found.ok) {
    const { endpoints } = found;
    return {
      found: true,
      authorizeUrl: endpoints.authorizeEndpoint,
      tokenUrl: endpoints.tokenEndpoint,
      registrationSupported: endpoints.registrationEndpoint !== null,
      scopesSupported: endpoints.scopesSupported,
    };
  }
  if (found.reason === 'none') return { found: false };
  throw new McpConnectError(
    `Cannot discover: ${found.error}`,
    found.reason === 'failed' ? 'unreachable' : 'invalid',
  );
};
