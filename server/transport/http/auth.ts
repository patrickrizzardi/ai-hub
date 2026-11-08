import { httpStatusCode, rateLimitHook } from 'yinzerflow';
import type { Context, RouteGroup, StoreConfig } from 'yinzerflow';
import { deleteSession, SESSION_TTL_SECONDS } from '../../modules/auth/sessions';
import { editorSignIn } from '../../modules/editor/signIn';
import {
  BCRYPT_COST,
  createDummyHash,
  findAuthUser,
  logIn,
  signUp,
} from '../../modules/auth/users';
import type { SignedIn } from '../../modules/auth/users';
import { TOO_MANY_ATTEMPTS } from '../../../shared/validation/Auth';
import type { AuthResponse } from '../../../shared/validation/Auth';
import type { ErrorResponseBody } from '../../../shared/validation/ErrorResponse';
import type { AuthedContext } from '../hooks/auth';
import { clearedCookieOptions, SESSION_COOKIE, sessionCookieOptions } from '../sessionCookie';
import { closeSessionSockets } from '../ws/register';

/*
 * /auth: signing up, in and out, shapes in shared/validation/Auth.ts. Signup and login are the only
 * public routes besides health (hooks/index.ts publicRoutes); logout and me need the session.
 *
 *   POST /auth/signup  { name, email, password } -> 201 { user } and the hub_session cookie;
 *                      400 with one issue per bad field, 409 'That email already has an account.'
 *   POST /auth/login   { email, password } -> 200 { user } and the cookie; 401
 *                      'Email or password is wrong.' for an unknown email and a wrong password alike
 *   POST /auth/logout  204; deletes this browser's session, closes the websockets opened on it
 *                      (the hub's and the editors'), ends the editor sign-ins made from it and
 *                      expires its cookie
 *   GET  /auth/me      200 { user }, or the hook's 401 with no live session
 *
 * Signup and login each allow ATTEMPTS_PER_MINUTE requests a minute per client address, counted in
 * Dragonfly with the global limiter's counters (the library's rateLimitHook, one budget per route)
 * and counted whether they succeed or not; past it the answer is 429 'Too many attempts. Try again
 * in a minute.' The global limiter still applies on top.
 */

export const ATTEMPTS_PER_MINUTE = 10;

export interface AuthRouteOptions {
  // the store the per-route limits keep their counters in (the app's rate limiter store)
  store: StoreConfig;
  // bcrypt's cost for new passwords and the unknown-email check; BCRYPT_COST unless a test lowers it
  bcryptCost?: number;
  attemptsPerMinute?: number;
}

const attemptLimit = (
  name: string,
  store: StoreConfig,
  max: number,
): ReturnType<typeof rateLimitHook> =>
  rateLimitHook({
    name,
    window: '1m',
    max,
    store,
    handler: (ctx): ErrorResponseBody => {
      ctx.response.setStatusCode(httpStatusCode.tooManyRequests);
      return { error: TOO_MANY_ATTEMPTS };
    },
  });

const signedIn = (ctx: Context, { user, token }: SignedIn): AuthResponse => {
  ctx.cookies.set(
    SESSION_COOKIE,
    token,
    sessionCookieOptions(ctx.request.headers['host'], SESSION_TTL_SECONDS),
  );
  return { user };
};

export const registerAuthRoutes = (
  api: RouteGroup,
  { store, bcryptCost = BCRYPT_COST, attemptsPerMinute = ATTEMPTS_PER_MINUTE }: AuthRouteOptions,
): void => {
  // made now, so the first sign-in with an unknown email does not wait for it; a failure here shows
  // again on that sign-in, which awaits the same promise
  createDummyHash(bcryptCost).catch(() => undefined);

  api.post(
    '/auth/signup',
    async (ctx: Context): Promise<AuthResponse> => {
      const answer = signedIn(ctx, await signUp(ctx.request.body, bcryptCost));
      ctx.response.setStatusCode(httpStatusCode.created);
      return answer;
    },
    { beforeHooks: [attemptLimit('signup', store, attemptsPerMinute)] },
  );

  api.post(
    '/auth/login',
    async (ctx: Context): Promise<AuthResponse> =>
      signedIn(ctx, await logIn(ctx.request.body, bcryptCost)),
    { beforeHooks: [attemptLimit('login', store, attemptsPerMinute)] },
  );

  // The cookie is cleared and the session's websockets closed even when the delete fails, which
  // still answers as an error.
  api.post('/auth/logout', async (ctx: AuthedContext): Promise<void> => {
    try {
      await deleteSession(ctx.state.session.id);
    } finally {
      ctx.cookies.set(SESSION_COOKIE, '', clearedCookieOptions(ctx.request.headers['host']));
      closeSessionSockets(ctx.state.session.id);
      editorSignIn().endHubSession(ctx.state.session.id);
    }
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.get('/auth/me', async (ctx: AuthedContext): Promise<AuthResponse | ErrorResponseBody> => {
    const user = await findAuthUser(ctx.state.userId);
    // null only when the user was deleted between the hook's session lookup and this read
    if (user !== null) return { user };
    ctx.response.setStatusCode(httpStatusCode.unauthorized);
    return { error: 'Not signed in' };
  });
};
