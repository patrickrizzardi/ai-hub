import { httpStatusCode, rateLimitHook } from 'yinzerflow';
import type { Context, RouteGroup, StoreConfig } from 'yinzerflow';
import { deleteSession, SESSION_TTL_SECONDS } from '../../modules/auth/sessions';
import { editorSignIn } from '../../modules/editor/signIn';
import {
  BCRYPT_COST,
  changePassword,
  createDummyHash,
  findAuthUser,
  logIn,
  signUp,
} from '../../modules/auth/users';
import type { SignedIn } from '../../modules/auth/users';
import { SIGN_UP_CLOSED, TOO_MANY_ATTEMPTS } from '../../../shared/validation/Auth';
import type { AuthResponse } from '../../../shared/validation/Auth';
import type { ErrorResponseBody } from '../../../shared/validation/ErrorResponse';
import type { AuthedContext } from '../hooks/auth';
import { clearedCookieOptions, sessionCookieName, sessionCookieOptions } from '../sessionCookie';
import { closeSessionSockets } from '../ws/register';

/*
 * /auth: signing up, in and out, and changing a password, shapes in shared/validation/Auth.ts.
 * Signup and login are the only public routes besides health (hooks/index.ts publicRoutes); logout,
 * me and password need the session.
 *
 *   POST /auth/signup  403 'Sign-up is closed.' while SIGN_UP_OPEN is false, which only a code
 *                      change turns on, and then { name, email, password } -> 201 { user } and the
 *                      session cookie (sessionCookie.ts names it by the request's Host);
 *                      400 with one issue per bad field, 409 'That email already has an account.'
 *   POST /auth/login   { email, password } -> 200 { user } and the cookie; 401
 *                      'Email or password is wrong.' for an unknown email and a wrong password alike
 *   POST /auth/logout  204; deletes this browser's session, closes the websockets opened on it
 *                      (the hub's and the editors'), ends the editor sign-ins made from it and
 *                      expires its cookie
 *   GET  /auth/me      200 { user }, or the hook's 401 with no live session
 *   POST /auth/password { currentPassword, newPassword } -> 204; stores the new password (bcrypt,
 *                      cost 12) and deletes every other session of the user in one transaction,
 *                      then closes their websockets and ends their editor sign-ins as logout does;
 *                      this browser's session and cookie stay. 400 with one issue per bad field,
 *                      a wrong current password being 'Current password is wrong.' under
 *                      currentPassword; 401 when this session has ended, before or while the
 *                      change ran, whatever the current password given
 *
 * Signup, login and password each allow ATTEMPTS_PER_MINUTE requests a minute per client address
 * (the client behind the LAN proxy, not the proxy: transport/clientAddress.ts), counted in
 * Dragonfly with the global limiter's counters (the library's rateLimitHook, one budget per route)
 * and counted whether they succeed or not; past it the answer is 429 'Too many attempts. Try again
 * in a minute.' Password's hook runs after the sign-in hook, so only a signed-in request counts. The
 * global limiter still applies on top.
 */

export const ATTEMPTS_PER_MINUTE = 10;

const SIGN_UP_OPEN = false;

export interface AuthRouteOptions {
  // the store the per-route limits keep their counters in (the app's rate limiter store)
  store: StoreConfig;
  // bcrypt's cost for new passwords and the unknown-email check; BCRYPT_COST unless a test lowers it
  bcryptCost?: number;
  attemptsPerMinute?: number;
  signUpOpen?: boolean;
  // the key a request counts under (transport/clientAddress.ts); the app's own, so these limits and
  // the global one agree on who the client is
  keyOf: (ctx: Context) => string;
}

const attemptLimit = (
  name: string,
  store: StoreConfig,
  max: number,
  keyOf: (ctx: Context) => string,
): ReturnType<typeof rateLimitHook> =>
  rateLimitHook({
    name,
    window: '1m',
    max,
    store,
    keyGenerator: keyOf,
    handler: (ctx): ErrorResponseBody => {
      ctx.response.setStatusCode(httpStatusCode.tooManyRequests);
      return { error: TOO_MANY_ATTEMPTS };
    },
  });

// A sign-in session's row is gone: what was open on it goes too, the hub's websockets (closed 1008)
// and the editor sign-ins and windows made from it.
const endedSession = (sessionId: number): void => {
  closeSessionSockets(sessionId);
  editorSignIn().endHubSession(sessionId);
};

const signedIn = (ctx: Context, { user, token }: SignedIn): AuthResponse => {
  ctx.cookies.set(
    sessionCookieName(ctx.request.headers['host']),
    token,
    sessionCookieOptions(ctx.request.headers['host'], SESSION_TTL_SECONDS),
  );
  return { user };
};

export const registerAuthRoutes = (
  api: RouteGroup,
  {
    store,
    bcryptCost = BCRYPT_COST,
    attemptsPerMinute = ATTEMPTS_PER_MINUTE,
    signUpOpen = SIGN_UP_OPEN,
    keyOf,
  }: AuthRouteOptions,
): void => {
  // made now, so the first sign-in with an unknown email does not wait for it; a failure here shows
  // again on that sign-in, which awaits the same promise
  createDummyHash(bcryptCost).catch(() => undefined);

  api.post(
    '/auth/signup',
    async (ctx: Context): Promise<AuthResponse | ErrorResponseBody> => {
      if (!signUpOpen) {
        ctx.response.setStatusCode(httpStatusCode.forbidden);
        return { error: SIGN_UP_CLOSED };
      }
      const answer = signedIn(ctx, await signUp(ctx.request.body, bcryptCost));
      ctx.response.setStatusCode(httpStatusCode.created);
      return answer;
    },
    { beforeHooks: [attemptLimit('signup', store, attemptsPerMinute, keyOf)] },
  );

  api.post(
    '/auth/login',
    async (ctx: Context): Promise<AuthResponse> =>
      signedIn(ctx, await logIn(ctx.request.body, bcryptCost)),
    { beforeHooks: [attemptLimit('login', store, attemptsPerMinute, keyOf)] },
  );

  // The cookie is cleared and the session's websockets closed even when the delete fails, which
  // still answers as an error.
  api.post('/auth/logout', async (ctx: AuthedContext): Promise<void> => {
    try {
      await deleteSession(ctx.state.session.id);
    } finally {
      const { host } = ctx.request.headers;
      ctx.cookies.set(sessionCookieName(host), '', clearedCookieOptions(host));
      endedSession(ctx.state.session.id);
    }
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  // The other sessions are ended only once the change has committed; this one and its cookie stay.
  api.post(
    '/auth/password',
    async (ctx: AuthedContext): Promise<void> => {
      const ended = await changePassword(
        ctx.state.userId,
        ctx.state.session.id,
        ctx.request.body,
        bcryptCost,
      );
      for (const id of ended) endedSession(id);
      ctx.response.setStatusCode(httpStatusCode.noContent);
    },
    { beforeHooks: [attemptLimit('password', store, attemptsPerMinute, keyOf)] },
  );

  api.get('/auth/me', async (ctx: AuthedContext): Promise<AuthResponse | ErrorResponseBody> => {
    const user = await findAuthUser(ctx.state.userId);
    // null only when the user was deleted between the hook's session lookup and this read
    if (user !== null) return { user };
    ctx.response.setStatusCode(httpStatusCode.unauthorized);
    return { error: 'Not signed in' };
  });
};
