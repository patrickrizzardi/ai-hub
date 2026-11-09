import { httpStatusCode } from 'yinzerflow';
import type { Context, HandlerCallback, HandlerCallbackGenerics } from 'yinzerflow';
import { findLiveSession, findSession, renewSession } from '../../modules/auth/sessions';
import type { SignInSession } from '../../modules/auth/sessions';
import { log } from '../log';
import { sessionCookieName, sessionCookieOptions, sessionTokenOf } from '../sessionCookie';

/*
 * Who is calling: the unexpired sign-in session the request's session cookie holds (the name its
 * Host reads, sessionCookie.ts; modules/auth/sessions.ts), or nobody. Sign-up and sign-in make the session
 * (transport/http/auth.ts).
 *
 * requireUser runs for every HTTP request and websocket upgrade of the app, and stores the user and
 * the session in the request's state; a websocket route reads them from there
 * (transport/ws/register.ts) rather than looking the session up twice, and keeps the session so the
 * connection is closed when that session ends. The editor proxy never reads the hub's session cookie
 * (each editor is on a host of its own); it signs a browser in with an editor session bound to a hub
 * session, and asks liveSessionById whether that hub session is still live
 * (modules/editor/signIn.ts). Both read sessions through this module, which is the seam the test
 * harness replaces (test/signInStandIn.ts).
 *
 * requireUser also renews the session when it is due (renewSession) and sets the cookie again with
 * the session's new end, so the browser keeps it as long as the hub honours it. A websocket upgrade
 * renews nothing: the library's 101 answer carries none of the response's cookies, so a renewal
 * there would move the row's end and leave the browser's cookie to expire first. The editor proxy
 * renews nothing either; the app's own requests do. A renewal that fails is logged and the request
 * goes on with the session as found, which is still valid: the next request tries again.
 */

type RequestHeaders = Record<string, string | undefined>;

// The hub session with this id while it is live, else null.
export const liveSessionById = async (id: number): Promise<SignInSession | null> =>
  findLiveSession(id);

// The context of a request that passed requireUser: `ctx.state.userId` is the signed-in user and
// `ctx.state.session` the session the cookie holds. requireUser is a global hook (hooks/index.ts)
// that runs for every route not named in publicRoutes, so a handler of a protected route types its
// ctx as this and reads them directly.
export interface Authed extends HandlerCallbackGenerics {
  state: { userId: number; session: SignInSession };
}
export type AuthedContext = Context<Authed>;

const isUpgrade = (headers: RequestHeaders): boolean =>
  headers['upgrade']?.toLowerCase() === 'websocket';

const renewOrKeep = async (session: SignInSession): Promise<SignInSession | null> => {
  try {
    return await renewSession(session);
  } catch (error) {
    log.warn('session renewal failed; the request goes on with the session as found', error);
    return null;
  }
};

/*
 * The sign-in session a request's session cookie holds, with its token, or null: the one check of
 * the cookie (named by the request's Host, sessionCookie.ts), which requireUser runs for the app and
 * the media listener (modules/images/media.ts) runs for itself, renewing nothing.
 */
export const signedInBy = async (
  headers: RequestHeaders,
): Promise<{ token: string; session: SignInSession } | null> => {
  const token = sessionTokenOf(headers['cookie'], headers['host']);
  const session = token === null ? null : await findSession(token);
  return token === null || session === null ? null : { token, session };
};

export const requireUser: HandlerCallback = async (ctx) => {
  const { headers } = ctx.request;
  const signedIn = await signedInBy(headers);
  if (signedIn === null) {
    ctx.response.setStatusCode(httpStatusCode.unauthorized);
    return { error: 'Not signed in' };
  }
  const { token, session: found } = signedIn;
  const renewed = isUpgrade(headers) ? null : await renewOrKeep(found);
  if (renewed !== null) {
    const left = Math.round((renewed.expiresAt.getTime() - Date.now()) / 1000);
    ctx.cookies.set(
      sessionCookieName(headers['host']),
      token,
      sessionCookieOptions(headers['host'], left),
    );
  }
  ctx.state['userId'] = found.userId;
  ctx.state['session'] = renewed ?? found;
  return undefined;
};
