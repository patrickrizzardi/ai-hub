import type { YinzerFlow } from 'yinzerflow';
import { requireUser } from './auth';
import { announceConnectionClose } from './connectionClose';
import { refuseForeignOrigin } from './origin';

/*
 * The hooks that run on every request, in the order they run. The library's own order is:
 * beforeRouting hooks, routing, its rate limiter, the global beforeAll hooks below, then for a
 * matched route its group hooks, its own and the handler, and for a path with no route the
 * not-found handler. A websocket upgrade runs the same stages before the route's `upgrade`. A hook
 * only one route needs sits next to that route.
 *
 * beforeAll runs on every path, routed or not, after the rate limiter: an unsigned caller gets 401
 * on a made-up path as on a real one, so the answers do not map the routes, and every refusal is
 * throttled. A beforeRouting hook runs ahead of the limiter, so one that answers is never
 * throttled; that stage is for hooks that must run before routing.
 *
 * The cross-site check (origin.ts) runs first and on every path, the public ones included: sign-up
 * and sign-in set the session cookie, so a foreign page must not be able to post to them either.
 */

// Routes that answer without a signed-in user, matched by the library's routesToExclude: the health
// check, which a container healthcheck calls with no credentials, sign-up and sign-in, which
// are how a caller gets a session, and the MCP OAuth callback, which a provider's redirect reaches
// with no session cookie (modules/mcp/oauthConnect.ts). Everything not listed is protected, sign-out and /auth/me
// included, and so are routes added later: a new route can only be public by being named here.
//
// The library matches hooks and routes against one canonical path: the query string is ignored and
// a traversal such as '/public/../secret' or '/public/..%2fsecret' is answered 400 before any hook,
// so an exact path or a trailing wildcard ('/public/*') both hold (verified against 0.10.0, see
// `git log --grep=yinzerflow`).
export const publicRoutes: Array<string> = [
  '/api/v1/health',
  '/api/v1/auth/signup',
  '/api/v1/auth/login',
  '/api/v1/mcp-oauth/callback',
  '/api/v1/webhooks/github',
];

export const registerHooks = (app: YinzerFlow, allowedOrigins: ReadonlyArray<string>): void => {
  app.beforeRouting([announceConnectionClose]);
  app.beforeAll([refuseForeignOrigin(allowedOrigins)]);
  app.beforeAll([requireUser], { routesToExclude: publicRoutes });
};
