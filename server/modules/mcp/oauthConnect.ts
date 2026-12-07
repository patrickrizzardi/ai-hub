import * as v from 'valibot';
import McpServer from '../../database/models/McpServer';
import { McpOAuthStartSchema } from '../../../shared/validation/McpServer';
import type {
  McpConnectResult,
  McpOAuthFailureCode,
  McpOAuthSettings,
  McpOAuthStarted,
  McpOAuthStatus,
} from '../../../shared/validation/McpServer';
import { SecretOpenError } from '../secrets/crypto';
import { SecretsError } from '../secrets/errors';
import { readMcpKey } from '../secrets/store';
import { McpConnectError } from './errors';
import {
  authorizeUrlOf,
  connectFetch,
  exchangeCode,
  newPkce,
  registerWithServer,
} from './oauthExchange';
import type { Client, ClientOutcome } from './oauthExchange';
import { findEndpoints } from './oauthEndpoints';
import { consumeFlow, newState, pendingUntil, saveFlow } from './oauthFlows';
import type { FlowSecrets } from './oauthFlows';
import { redirectFor, MCP_PAGE_PATH } from './oauthRedirect';
import { readState } from './oauthState';
import { describeFailure } from './remoteClient';
import { ownServerOrThrow, saveConnectFailure, saveConnectedSignIn } from './servers';

/*
 * The browser sign-in ("Connect") of a remote MCP server: one OAuth 2.0 authorization code flow
 * with PKCE (S256) for any server that speaks it. The routes (transport/http/mcpOAuth.ts) and the
 * contract are written out in shared/validation/McpServer.ts.
 *
 * startConnect: finds the endpoints (oauthEndpoints.ts: typed addresses, else the server's metadata),
 * settles the client (the one given, the one the server holds, or a fresh registration, RFC 7591),
 * stores the flow sealed under a new random state (oauthFlows.ts) and answers the provider's address.
 * Nothing about the client or the tokens is stored on the server until the callback succeeds, so a
 * failed or abandoned Connect never replaces a working sign-in.
 *
 * finishConnect: the provider's redirect back. It has no session (the session cookie is SameSite
 * Strict and is not sent on that cross-site hop), so who and which server come only from the stored
 * flow, which one DELETE spends: a forged, replayed or expired state finds nothing. It exchanges the
 * code (oauthExchange.ts) and stores the tokens with saveConnectedSignIn. Every outcome that can be
 * tied to a server is saved on it (oauthConnectResult) and pushed, so the tab that did not open the
 * provider's page learns it.
 */

const emptySettings = (): McpOAuthSettings => ({
  scope: null,
  extraParams: {},
  authorizeUrl: null,
  tokenUrl: null,
  registrationUrl: null,
  tokenPath: null,
});

const invalid = (message: string): McpConnectError => new McpConnectError(message, 'invalid');

// The client secret the server holds, null when it holds none or has no sign-in; throws McpConnectError when unreadable.
const storedClientSecret = async (server: McpServer): Promise<string | null> => {
  if (server.oauthSecretId === null) return null;
  try {
    return readState(await readMcpKey(server.userId, server.oauthSecretId))?.clientSecret ?? null;
  } catch (error) {
    if (error instanceof SecretOpenError || error instanceof SecretsError) {
      throw invalid(
        "The stored OAuth sign-in can't be read with the hub's key. Enter the client secret again.",
      );
    }
    throw error;
  }
};

// The client to sign in with, as `start` documents it in shared/validation/McpServer.ts.
const settleClient = async (
  server: McpServer,
  start: v.InferOutput<typeof McpOAuthStartSchema>,
  registration: { offered: boolean; register: () => Promise<ClientOutcome> },
): Promise<Client> => {
  if (start.clientId !== undefined) {
    const secret =
      start.clientSecret ??
      (start.clientId === server.oauthClientId ? await storedClientSecret(server) : null);
    return { clientId: start.clientId, clientSecret: secret, tokenAuthMethod: null };
  }
  if (!registration.offered) {
    throw invalid(
      "No client ID was entered and the server offers no dynamic client registration. Enter the client ID and secret from the provider's app, or the registration address if the server has one.",
    );
  }
  const registered = await registration.register();
  if (!registered.ok) throw invalid(registered.error);
  return registered.client;
};

/*
 * Starts a Connect for the user's server and answers the provider's authorization address. Up to
 * five requests (discovery, registration), each cut off at 15 s; one insert.
 */
export const startConnect = async (
  userId: number,
  serverId: number,
  input: unknown,
  host: string | undefined,
): Promise<McpOAuthStarted> => {
  const start = v.parse(McpOAuthStartSchema, input);
  const server = await ownServerOrThrow(userId, serverId);
  // its url is the loopback of the SSH server it runs on, reached only through the tunnel: fetched
  // from here it would be the hub's own loopback (any port the owner names, over plain http)
  if (server.sshServerId !== null) {
    throw invalid(
      'A server that runs on an SSH server has no sign-in, so it cannot be connected with OAuth',
    );
  }
  const redirect = redirectFor(host);
  if (!redirect.ok) throw invalid(redirect.error);
  const settings = server.oauthSettings ?? emptySettings();
  const found = await findEndpoints(
    server.url,
    {
      authorizeUrl: settings.authorizeUrl,
      tokenUrl: settings.tokenUrl,
      registrationUrl: settings.registrationUrl,
    },
    connectFetch(),
  );
  if (!found.ok) throw invalid(`Cannot start: ${found.error}`);
  const { endpoints } = found;
  if (endpoints.pkceMethods !== undefined && !endpoints.pkceMethods.includes('S256')) {
    throw invalid(
      'Cannot start: the server does not support PKCE with S256, which the hub requires',
    );
  }
  const client = await settleClient(server, start, {
    offered: endpoints.registrationEndpoint !== null,
    register: async () => registerWithServer(endpoints, redirect.redirectUri, settings.scope),
  });
  const state = newState();
  const pkce = newPkce();
  await saveFlow(userId, serverId, state, {
    codeVerifier: pkce.verifier,
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    tokenAuthMethod: client.tokenAuthMethod,
    serverUrl: server.url,
    redirectUri: redirect.redirectUri,
    authorizationServerUrl: endpoints.authorizationServerUrl,
    tokenEndpoint: endpoints.tokenEndpoint,
    issuer: endpoints.issuer,
    requiresIssuerParameter: endpoints.requiresIssuerParameter,
    resource: endpoints.resource,
    ...(endpoints.tokenAuthMethods === undefined
      ? {}
      : { tokenAuthMethods: endpoints.tokenAuthMethods }),
    settings,
  });
  return {
    authorizeUrl: authorizeUrlOf(endpoints, {
      clientId: client.clientId,
      redirectUri: redirect.redirectUri,
      state,
      challenge: pkce.challenge,
      settings,
    }),
  };
};

export const connectStatus = async (userId: number, serverId: number): Promise<McpOAuthStatus> => {
  const server = await ownServerOrThrow(userId, serverId);
  const until = await pendingUntil(userId, serverId);
  return { connected: server.oauthSecretId !== null, pendingUntil: until?.toISOString() ?? null };
};

// What the provider redirected back with (`iss` is RFC 9207's issuer identifier).
export interface CallbackQuery {
  state: string | undefined;
  code: string | undefined;
  error: string | undefined;
  errorDescription: string | undefined;
  iss: string | undefined;
}

const MAX_DETAIL_CHARS = 200;

const failureLocation = (
  origin: string,
  reason: McpOAuthFailureCode,
  serverId: number | null,
): string => {
  const query = new URLSearchParams({ oauth: 'failed', reason });
  if (serverId !== null) query.set('server', String(serverId));
  return `${origin}${MCP_PAGE_PATH}?${query.toString()}`;
};

const failed = (reason: McpOAuthFailureCode, detail: string | null): McpConnectResult => ({
  at: new Date().toISOString(),
  ok: false,
  reason,
  detail: detail === null ? null : detail.slice(0, MAX_DETAIL_CHARS),
});

export type CallbackOutcome =
  // where to send the browser (always the hub's own page); null: no place is known, the route answers 400
  string | null;

// Why the provider's redirect itself refuses the sign-in (it said no, or came from the wrong issuer, or
// brought no code), or null when it brought a code to exchange.
const refusedBy = (
  query: CallbackQuery,
  secrets: FlowSecrets,
): { reason: McpOAuthFailureCode; detail: string } | null => {
  if (query.error !== undefined) {
    const said = [query.error, query.errorDescription]
      .filter((part) => part !== undefined)
      .join(': ');
    const credentials = [
      secrets.codeVerifier,
      ...(secrets.clientSecret === null ? [] : [secrets.clientSecret]),
    ];
    return { reason: 'provider_denied', detail: describeFailure(said, credentials) };
  }
  const issuerWrong =
    (query.iss !== undefined && secrets.issuer !== null && query.iss !== secrets.issuer) ||
    (secrets.requiresIssuerParameter && query.iss === undefined);
  if (issuerWrong) {
    return {
      reason: 'state_invalid',
      detail: 'the answer did not come from the server that was asked (issuer mismatch)',
    };
  }
  if (query.code === undefined || query.code === '') {
    return { reason: 'provider_denied', detail: 'the provider sent no code' };
  }
  return null;
};

/*
 * Finishes a Connect from the provider's redirect and answers where the browser goes next. At most
 * one token request. Never throws for anything the provider or the browser sent.
 */
export const finishConnect = async (
  query: CallbackQuery,
  host: string | undefined,
): Promise<CallbackOutcome> => {
  const flow =
    query.state === undefined || query.state === '' ? null : await consumeFlow(query.state);
  if (flow === null) {
    const redirect = redirectFor(host);
    return redirect.ok ? failureLocation(redirect.origin, 'state_invalid', null) : null;
  }
  const { userId, mcpServerId, secrets } = flow;
  const { origin } = new URL(secrets.redirectUri);
  const fail = async (reason: McpOAuthFailureCode, detail: string | null): Promise<string> => {
    await saveConnectFailure(userId, mcpServerId, failed(reason, detail));
    return failureLocation(origin, reason, mcpServerId);
  };
  const refusal = refusedBy(query, secrets);
  if (refusal !== null) return fail(refusal.reason, refusal.detail);
  const { code } = query;
  if (code === undefined) return fail('provider_denied', 'the provider sent no code');
  const server = await McpServer.findOne({ where: { id: mcpServerId, userId } });
  if (server === null || server.url !== secrets.serverUrl) return fail('server_changed', null);
  const exchanged = await exchangeCode(secrets, code);
  if (!exchanged.ok) return fail(exchanged.reason, exchanged.detail);
  try {
    const saved = await saveConnectedSignIn({
      userId,
      id: mcpServerId,
      expectedUrl: secrets.serverUrl,
      signIn: {
        clientId: secrets.clientId,
        state: {
          clientSecret: secrets.clientSecret,
          refreshToken: exchanged.tokens.refreshToken,
          accessToken: exchanged.tokens.accessToken,
          accessExpiresAt: exchanged.tokens.accessExpiresAt,
        },
      },
      result: { at: new Date().toISOString(), ok: true, reason: null, detail: null },
    });
    if (saved === null) return await fail('server_changed', null);
  } catch (error) {
    // the store's errors hold nothing of the statement (servers.ts guardedWrite), so the message is safe
    console.error(
      `Saving the OAuth sign-in of MCP server ${mcpServerId} failed`,
      error instanceof Error ? error.message : 'unknown error',
    );
    return fail('not_saved', null);
  }
  return `${origin}${MCP_PAGE_PATH}?${new URLSearchParams({ oauth: 'connected', server: String(mcpServerId) }).toString()}`;
};
