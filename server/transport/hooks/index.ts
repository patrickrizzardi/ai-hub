import type { YinzerFlow } from 'yinzerflow';
import { requireUser } from './auth';

/*
 * The hooks that run on every request, in the order they run. The library's own order is: its
 * rate limiter (a global hook it registers first), the global hooks below, the route's group
 * hooks, the route's own, then the handler. A hook only one route needs sits next to that route.
 */

// Routes that answer without a signed-in user, matched by the library's routesToExclude. Empty
// until login exists. Everything not listed is protected, including routes added later, so a new
// route can only be public by being named here.
//
// Exact paths only, never a wildcard ('/public/*'): YinzerFlow 0.8.0 compares the raw request path
// to the pattern before the router decodes it, so '/public/..%2fsecret' skips the hook and still
// reaches '/secret'. An exact entry fails closed ('/login?x=1' and '/login/' get a 401 rather than
// skipping the hook). See .claude/plans/parked.md, "YinzerFlow hook matching".
export const publicRoutes: Array<string> = [];

export const registerHooks = (app: YinzerFlow): void => {
  // routesToInclude is required by the library's types (0.8.0) though its runtime treats it as
  // optional; an empty list means "every route".
  app.beforeAll([requireUser], { routesToExclude: publicRoutes, routesToInclude: [] });
};
