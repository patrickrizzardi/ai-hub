import { httpStatusCode, rejectUpgrade, wsReadyState } from 'yinzerflow';
import type { WebSocket as Socket, WebSocketHandlers, YinzerFlow } from 'yinzerflow';
import type { ErrorResponseBody } from '../../../shared/validation/ErrorResponse';
import { resolveUser } from '../hooks/auth';

/*
 * The one way to register a websocket route: every ws route goes through registerWsRoute, never
 * through app.ws directly. What YinzerFlow 0.10.0 does with websockets, and what this adds:
 *
 *  - An upgrade passes the global rate limiter and the global hooks first, so requireUser
 *    (hooks/index.ts) answers an unsigned caller with 401 before any route code runs, and the
 *    library then checks the Origin header against the allowed list (options.ts). The helper still
 *    owns `upgrade` and authenticates on its own, so a route stays closed on an app without that
 *    hook: it refuses with 403 when an Origin is sent that is not on the allowed list, which also
 *    covers the empty list the library would read as "allow every origin", and with 401 unless
 *    resolveUser knows the caller. No Origin at all is a non-browser client and is let through. ws.data is then { userId }. A throw in `upgrade` is answered by the app's
 *    onError handler, as an HTTP request's would be.
 *  - A handler may be async. A throw or a rejection in open, message, close or drain reaches the
 *    route's `error` handler, or with none is logged by the library; either way the message is
 *    consumed and the connection stays open.
 *  - `ws.send` never throws and returns what became of the frame: 'sent', 'buffered', or
 *    'dropped' once the connection is closed. A client that falls about 1 MiB behind is closed by
 *    the library.
 *  - Liveness: the server pings every connection every 30 s and closes one that does not answer
 *    ("Heartbeat timeout"); browsers answer pings on their own, so a listen-only client stays
 *    connected. The 120 s idle timeout therefore needs nothing from the client. A client that
 *    wants to check the connection itself sends an app-level `ping`.
 *  - The global rate limiter counts upgrades but not messages; the per-connection message limit is
 *    the library's own (options.ts), and connections per IP are capped by the library at 50.
 *  - Channels (`ws.subscribe`, `app.publish`) live in process memory, and a closed connection
 *    leaves its channels on its own. Joining a channel is the route's decision, so the route
 *    checks the user may follow it before it subscribes, and subscribes only while isOpen: the
 *    library adds a closed connection to a channel too, and nothing would ever remove it.
 */

export interface WsData {
  userId: number;
}

export type WsSocket = Socket<WsData>;

export const isOpen = (ws: WsSocket): boolean => ws.readyState === wsReadyState.open;

// A route's handlers: everything but `upgrade`, which is the helper's. A handler may be async.
export interface WsHandlers {
  open?: (ws: WsSocket) => void | Promise<void>;
  message?: (ws: WsSocket, data: Buffer | string, isBinary: boolean) => void | Promise<void>;
  close?: (ws: WsSocket, code: number, reason: string) => void | Promise<void>;
  error?: (ws: WsSocket, error: Error) => void | Promise<void>;
  drain?: (ws: WsSocket) => void | Promise<void>;
}

export interface WsRoute {
  path: string;
  // lowercased origins (options.ts); empty refuses every upgrade that sends an Origin
  allowedOrigins: Array<string>;
  handlers: WsHandlers;
}

const notSignedIn: ErrorResponseBody = { error: 'Not signed in' };

const authenticate =
  (allowedOrigins: Array<string>): NonNullable<WebSocketHandlers<WsData>['upgrade']> =>
  (request) => {
    const origin = request.headers['origin']?.toLowerCase();
    // Browsers always send Origin; no Origin means a client that is no browser (see options.ts).
    if (origin !== undefined && !allowedOrigins.includes(origin)) return false;
    const userId = resolveUser(request.headers);
    return userId === null ? rejectUpgrade(httpStatusCode.unauthorized, notSignedIn) : { userId };
  };

// Must run before app.listen(). The path is the full path: app.group does not cover ws routes.
export const registerWsRoute = (
  app: YinzerFlow,
  { path, allowedOrigins, handlers }: WsRoute,
): void => {
  // upgrade last, so nothing in handlers can replace it
  app.ws<WsData>(path, { ...handlers, upgrade: authenticate(allowedOrigins) });
};
