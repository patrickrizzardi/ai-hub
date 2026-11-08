import { httpStatusCode } from 'yinzerflow';
import type { HandlerCallback } from 'yinzerflow';
import { isAllowedOrigin } from '../ws/options';

/*
 * The cross-site request check: any request that can change something (every method but GET, HEAD
 * and OPTIONS) and carries an Origin header must come from one of the hub client's origins, the
 * list WS_ALLOWED_ORIGINS gives (ws/options.ts readAllowedOrigins), or it is answered 403 before
 * any route code runs. Browsers send Origin on every such request, so a page on another site that
 * submits a form or a fetch to the hub is refused even if the browser were to send the session
 * cookie with it (SameSite=Strict already keeps it off). A request with no Origin is no browser's
 * and carries no one's cookie by accident; it still has to be signed in. GET, HEAD and OPTIONS
 * change nothing, and a websocket upgrade is a GET whose Origin the websocket's own check reads.
 *
 * CORS stays off: the client is served from an allowed origin through its dev server's proxy, so no
 * other origin needs to read an answer.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const refuseForeignOrigin =
  (allowedOrigins: ReadonlyArray<string>): HandlerCallback =>
  (ctx) => {
    if (SAFE_METHODS.has(ctx.request.method.toUpperCase())) return undefined;
    if (isAllowedOrigin(ctx.request.headers['origin'], allowedOrigins)) return undefined;
    ctx.response.setStatusCode(httpStatusCode.forbidden);
    return { error: 'Not allowed from this origin' };
  };
