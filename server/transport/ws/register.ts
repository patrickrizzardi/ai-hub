import { wsReadyState } from 'yinzerflow';
import type { WebSocket as Socket, WebSocketHandlers, YinzerFlow } from 'yinzerflow';
import { resolveUser } from '../hooks/auth';
import { log } from '../log';

/*
 * The one way to register a websocket route: every ws route goes through registerWsRoute, never
 * through app.ws directly. What YinzerFlow 0.9.0 does with websockets, and what this adds (see
 * .claude/plans/parked.md, "YinzerFlow websockets skip hooks and mishandle errors"):
 *
 *  - An upgrade never passes the HTTP hooks, so requireUser never runs for it, and a route with no
 *    `upgrade` handler accepts anyone. The helper owns `upgrade`: it refuses (403; the library has
 *    no 401 here) unless the Origin header is on the allowed list and resolveUser knows the caller,
 *    and ws.data is then { userId }. An empty list refuses every upgrade (options.ts). A throw in
 *    `upgrade` would drop the socket with no response, so the helper's never throws.
 *  - A throwing `message` handler with no `wsBeforeMessage` hook wedges its connection: the failing
 *    frame is handed to the handler again on every later frame. The helper installs a no-op
 *    `wsBeforeMessage` hook once per app, and wraps every handler in a try/catch (an async one in
 *    a catch of its promise), so a handler's failure is logged and its connection stays usable.
 *  - `ws.send` never throws and reports nothing: to a closed connection it silently does nothing.
 *    isOpen(ws) says whether a send can still arrive. A client that falls about 1 MiB behind is
 *    closed by the library.
 *  - Liveness: the server pings every connection every 30 s and closes one that does not answer
 *    ("Heartbeat timeout"); browsers answer pings on their own, so a listen-only client stays
 *    connected (a run held one past 135 s). The 120 s idle timeout therefore needs nothing from the
 *    client. A client that wants to check the connection itself sends an app-level `ping`.
 *  - The global rate limiter never sees upgrades or messages; the per-connection message limit is
 *    the library's own (options.ts), and connections per IP are capped by the library at 50.
 *  - Channels (`ws.subscribe`, `app.publish`) live in process memory, and a closed connection
 *    leaves its channels on its own. Joining a channel is the route's decision, so the route
 *    checks the user may follow it before it subscribes.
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

const hooked = new WeakSet<YinzerFlow>();

const installHooks = (app: YinzerFlow): void => {
  if (hooked.has(app)) return;
  hooked.add(app);
  // its presence alone stops a throwing handler from wedging the connection
  app.wsBeforeMessage([(): undefined => undefined]);
};

// Calls a handler so that neither a throw nor a rejected promise leaves it.
const guard = <A extends Array<unknown>>(
  path: string,
  name: string,
  handler: ((...args: A) => void | Promise<void>) | undefined,
): ((...args: A) => void) | undefined =>
  handler === undefined
    ? undefined
    : (...args): void => {
        const fail = (error: unknown): void => {
          log.error(`websocket ${path} ${name} handler failed`, error);
        };
        try {
          handler(...args)?.catch(fail);
        } catch (error) {
          fail(error);
        }
      };

export interface WsRoute {
  path: string;
  // lowercased origins (options.ts); empty refuses every upgrade
  allowedOrigins: Array<string>;
  handlers: WsHandlers;
}

const authenticate =
  (allowedOrigins: Array<string>): NonNullable<WebSocketHandlers<WsData>['upgrade']> =>
  (request) => {
    try {
      const origin = request.headers['origin']?.toLowerCase();
      if (origin === undefined || !allowedOrigins.includes(origin)) return false;
      const userId = resolveUser(request.headers);
      return userId === null ? false : { userId };
    } catch (error) {
      log.error('websocket upgrade failed', error);
      return false;
    }
  };

// Must run before app.listen(). The path is the full path: app.group does not cover ws routes.
export const registerWsRoute = (
  app: YinzerFlow,
  { path, allowedOrigins, handlers }: WsRoute,
): void => {
  installHooks(app);
  const wrapped: WebSocketHandlers<WsData> = { upgrade: authenticate(allowedOrigins) };
  const open = guard(path, 'open', handlers.open);
  const message = guard(path, 'message', handlers.message);
  const close = guard(path, 'close', handlers.close);
  const error = guard(path, 'error', handlers.error);
  const drain = guard(path, 'drain', handlers.drain);
  if (open) wrapped.open = open;
  if (message) wrapped.message = message;
  if (close) wrapped.close = close;
  if (error) wrapped.error = error;
  if (drain) wrapped.drain = drain;
  app.ws<WsData>(path, wrapped);
};
