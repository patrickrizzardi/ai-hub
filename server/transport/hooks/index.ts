import type { YinzerFlow } from 'yinzerflow';
import { requireUser } from './auth';

/*
 * The hooks that run on every matched request, in the order they run. The library's own order is:
 * beforeRouting hooks (every request), routing, its rate limiter (every request, matched or not),
 * the not-found handler, the global beforeAll hooks below, the route's group hooks, the route's
 * own, then the handler. A hook only one route needs sits next to that route.
 *
 * beforeAll never runs for a path with no route: it goes straight to the not-found handler. A hook
 * that must see every request, 404s included, is a beforeRouting hook, which runs before the rate
 * limiter, so one that answers early is never throttled.
 */

// Routes that answer without a signed-in user, matched by the library's routesToExclude. Empty
// until login exists. Everything not listed is protected, including routes added later, so a new
// route can only be public by being named here.
//
// The library matches hooks and routes against one canonical path: the query string is ignored and
// a traversal such as '/public/../secret' or '/public/..%2fsecret' is answered 400 before any hook,
// so an exact path or a trailing wildcard ('/public/*') both hold (verified against 0.9.0, see
// `git log --grep=yinzerflow`).
export const publicRoutes: Array<string> = [];

export const registerHooks = (app: YinzerFlow): void => {
  app.beforeAll([requireUser], { routesToExclude: publicRoutes });
};
