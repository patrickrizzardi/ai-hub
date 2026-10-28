import { httpStatusCode } from 'yinzerflow';
import type { Context, HandlerCallback, HandlerCallbackGenerics } from 'yinzerflow';

/*
 * Who is calling. A STAND-IN for login (see .claude/plans/parked.md, "Auth is a stub"): it does not
 * check anything about the caller, it answers with the one user the process was told to act as.
 *
 * It fails closed: with AUTH_STUB_USER_ID unset or not a positive integer, resolveUser returns null
 * and every protected request is a 401. Nothing defaults it: only an environment that sets it (a
 * developer's local .env) acts as that user, so a deploy that forgets to build real login serves
 * 401s instead of an open door.
 *
 * Both transports call resolveUser with the request's headers (lowercased names), requireUser for
 * HTTP and the websocket's upgrade (transport/ws), so they can never disagree about who someone
 * is; replacing the stub with real sessions means changing this one function. The stub reads no
 * header yet.
 */

const parsed = Number(Bun.env['AUTH_STUB_USER_ID']);
const stubUserId = Number.isInteger(parsed) && parsed > 0 ? parsed : null;

export type RequestHeaders = Record<string, string | undefined>;

export const resolveUser = (_headers: RequestHeaders): number | null => stubUserId;

// The context of a request that passed requireUser: `ctx.state.userId` is the signed-in user.
// requireUser is a global hook (hooks/index.ts) that runs for every route not named in
// publicRoutes, so a handler of a protected route types its ctx as this and reads the id directly.
export interface Authed extends HandlerCallbackGenerics {
  state: { userId: number };
}
export type AuthedContext = Context<Authed>;

export const requireUser: HandlerCallback = (ctx) => {
  const userId = resolveUser(ctx.request.headers);
  if (userId !== null) {
    ctx.state['userId'] = userId;
    return undefined;
  }
  ctx.response.setStatusCode(httpStatusCode.unauthorized);
  return { error: 'Not signed in' };
};
