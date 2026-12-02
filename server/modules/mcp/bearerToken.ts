import { BaseError } from 'sequelize';
import { sequelize } from '../../database/models';
import McpServer from '../../database/models/McpServer';
import { SecretOpenError } from '../secrets/crypto';
import { SecretsError } from '../secrets/errors';
import { statementFreeError } from '../secrets/guarded';
import { openMcpSecretIn, readMcpKey, replaceValue } from '../secrets/store';
import { readState, sealableState } from './oauthState';
import type { OAuthState } from './oauthState';
import { requestFreshTokens } from './oauthRefresh';

/*
 * The bearer token the hub connects to one remote MCP server with, resolved here and nowhere else:
 * null for a server with no sign-in, the opened API key, or an OAuth access token that is fresh.
 *
 * OAuth (migration 146): the server's one sealed secret holds the client secret, the refresh token
 * and the cached access token (oauthState.ts). A cached token is used while it has more than
 * REFRESH_MARGIN_MS left. Otherwise, or when the server refused the one in use (`rejectedToken`),
 * the token is renewed under the server's row lock (FOR NO KEY UPDATE, so it queues with a PATCH or
 * a delete of the server, which take FOR UPDATE, and not with an agent attachment). Inside the lock
 * the cached token is read again and reused when another connection already renewed it, so any
 * number of concurrent connections make one call to the token endpoint. The refresh token the
 * endpoint rotates and the new access token are written in the same update, and committed with the
 * lock released only after, since the old refresh token is dead the moment the new one is issued.
 *
 * Every failure is a value with a message that says what to do; nothing here returns, throws or logs
 * the client secret, a refresh token or an access token.
 */

export const REFRESH_MARGIN_MS = 5 * 60_000;

// What a server needs of itself to be signed in to; the secrets stay in the store until used.
export interface BearerSubject {
  id: number;
  userId: number;
  url: string;
  secretId: number | null;
  oauthSecretId: number | null;
}

export type BearerResolved =
  { ok: true; token: string | null; oauth: boolean } | { ok: false; error: string };

export interface ResolveOptions {
  // the access token the server just refused: it is renewed unless another connection already did
  rejectedToken?: string;
}

const UNREADABLE_KEY = "The stored API key can't be read with the hub's key. Enter the key again.";
const UNREADABLE_OAUTH =
  "The stored OAuth sign-in can't be read with the hub's key. Enter the client secret and refresh token again.";
const SIGN_IN_CHANGED = 'its sign-in changed while connecting. Try again.';
const NOT_SAVED =
  'the refreshed sign-in could not be saved. Try again; if that fails too, run the OAuth sign-in again and paste a new refresh token';

const NO_REFRESH_TOKEN =
  'its OAuth token expired or was refused and the sign-in has no refresh token to renew it. Click Connect again.';

// A token the provider gave with no expiry and no refresh token never runs out (oauthState.ts).
const neverExpires = (state: OAuthState): boolean =>
  state.refreshToken === null && state.accessExpiresAt === null;

const stillFresh = (
  state: OAuthState,
  now: number,
): state is OAuthState & { accessToken: string } =>
  state.accessToken !== null &&
  (neverExpires(state) ||
    (state.accessExpiresAt !== null && state.accessExpiresAt - now > REFRESH_MARGIN_MS));

const isOpenFailure = (error: unknown): boolean =>
  error instanceof SecretOpenError || error instanceof SecretsError;

const resolveKey = async (subject: BearerSubject): Promise<BearerResolved> => {
  if (subject.secretId === null) return { ok: true, token: null, oauth: false };
  try {
    return { ok: true, token: await readMcpKey(subject.userId, subject.secretId), oauth: false };
  } catch (error) {
    if (isOpenFailure(error)) return { ok: false, error: UNREADABLE_KEY };
    throw error;
  }
};

// The cached token when it is usable, without a lock or a write; null sends the caller to the lock.
const cachedToken = async (
  subject: BearerSubject,
  oauthSecretId: number,
): Promise<string | null> => {
  try {
    const state = readState(await readMcpKey(subject.userId, oauthSecretId));
    return state !== null && stillFresh(state, Date.now()) ? state.accessToken : null;
  } catch (error) {
    if (isOpenFailure(error)) return null;
    throw error;
  }
};

// Renews the token while holding the server's row lock; the transaction ends with the lock.
const renewUnderLock = async (
  subject: BearerSubject,
  rejectedToken: string | null,
): Promise<BearerResolved> =>
  sequelize.transaction(async (transaction): Promise<BearerResolved> => {
    const server = await McpServer.findOne({
      where: { id: subject.id, userId: subject.userId },
      transaction,
      lock: transaction.LOCK.NO_KEY_UPDATE,
    });
    if (server === null) return { ok: false, error: 'the server was removed while connecting' };
    if (server.oauthSecretId === null || server.oauthClientId === null) {
      return { ok: false, error: SIGN_IN_CHANGED };
    }
    const { secret, value } = await openMcpSecretIn(
      transaction,
      server.userId,
      server.oauthSecretId,
    );
    const state = readState(value);
    if (state === null) return { ok: false, error: UNREADABLE_OAUTH };
    // another connection renewed while this one waited for the lock: use its token
    if (stillFresh(state, Date.now()) && state.accessToken !== rejectedToken) {
      return { ok: true, token: state.accessToken, oauth: true };
    }
    if (state.refreshToken === null) return { ok: false, error: NO_REFRESH_TOKEN };
    const renewed = await requestFreshTokens({
      serverUrl: server.url,
      clientId: server.oauthClientId,
      clientSecret: state.clientSecret,
      refreshToken: state.refreshToken,
      tokenUrl: server.oauthSettings?.tokenUrl ?? null,
    });
    if (!renewed.ok) return renewed;
    // not a secrets change log line: a renewal runs hourly and is no change the owner made
    await replaceValue(
      transaction,
      secret,
      sealableState({
        clientSecret: state.clientSecret,
        refreshToken: renewed.tokens.refreshToken,
        accessToken: renewed.tokens.accessToken,
        accessExpiresAt: renewed.tokens.accessExpiresAt ?? Date.now(),
      }),
    );
    return { ok: true, token: renewed.tokens.accessToken, oauth: true };
  });

const resolveOAuth = async (
  subject: BearerSubject,
  oauthSecretId: number,
  options: ResolveOptions,
): Promise<BearerResolved> => {
  if (options.rejectedToken === undefined) {
    const cached = await cachedToken(subject, oauthSecretId);
    if (cached !== null) return { ok: true, token: cached, oauth: true };
  }
  try {
    return await renewUnderLock(subject, options.rejectedToken ?? null);
  } catch (error) {
    if (isOpenFailure(error)) return { ok: false, error: UNREADABLE_OAUTH };
    if (error instanceof BaseError) {
      console.error(
        `Renewing the OAuth sign-in of MCP server ${subject.id} failed`,
        statementFreeError('the MCP servers', error),
      );
      return { ok: false, error: NOT_SAVED };
    }
    throw error;
  }
};

/*
 * The bearer token for `subject`. One indexed read for a key or a cached OAuth token; a renewal
 * adds a transaction and up to four requests, at most 15 s each, and waits behind one already
 * running for the same server.
 */
export const resolveBearerToken = async (
  subject: BearerSubject,
  options: ResolveOptions = {},
): Promise<BearerResolved> =>
  subject.oauthSecretId === null
    ? resolveKey(subject)
    : resolveOAuth(subject, subject.oauthSecretId, options);
