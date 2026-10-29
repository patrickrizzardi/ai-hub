import type { YinzerFlow } from 'yinzerflow';
import { requireUser } from './auth';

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
 */

// Routes that answer without a signed-in user, matched by the library's routesToExclude: only the
// health check, which a container healthcheck calls with no credentials. Everything not listed is
// protected, including routes added later, so a new route can only be public by being named here.
//
// The library matches hooks and routes against one canonical path: the query string is ignored and
// a traversal such as '/public/../secret' or '/public/..%2fsecret' is answered 400 before any hook,
// so an exact path or a trailing wildcard ('/public/*') both hold (verified against 0.10.0, see
// `git log --grep=yinzerflow`).
export const publicRoutes: Array<string> = ['/api/v1/health'];

export const registerHooks = (app: YinzerFlow): void => {
  app.beforeAll([requireUser], { routesToExclude: publicRoutes });
};
