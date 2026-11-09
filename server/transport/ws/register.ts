import { httpStatusCode, rejectUpgrade, wsReadyState } from 'yinzerflow';
import type { WebSocket as Socket, WebSocketHandlers, YinzerFlow } from 'yinzerflow';
import type { ErrorResponseBody } from '../../../shared/validation/ErrorResponse';
import type { SignInSession } from '../../modules/auth/sessions';
import { liveSessionById } from '../hooks/auth';
import { log } from '../log';
import { isAllowedOrigin } from './options';

/*
 * The one way to register a websocket route: every ws route goes through registerWsRoute, never
 * through app.ws directly. What YinzerFlow 0.10.0 does with websockets, and what this adds:
 *
 *  - An upgrade passes the global rate limiter and the global hooks first, so requireUser
 *    (hooks/index.ts) answers an unsigned caller with 401 before any route code runs, and the
 *    library then checks the Origin header against the allowed list (options.ts). The helper still
 *    owns `upgrade` and refuses on its own, so a route stays closed on an app without that hook:
 *    it refuses with 403 when an Origin is sent that is not on the allowed list, and with 401
 *    unless the hook stored a signed-in user and their session in the upgrade's state (the library
 *    hands `upgrade` the same state object the global hooks wrote), which no hook does on an app
 *    without requireUser. No Origin at all is a non-browser client and is let through
 *    (options.ts isAllowedOrigin). ws.data is then { userId, sessionId, expiresAt }. A throw in
 *    `upgrade` is answered by the app's onError handler, as an HTTP request's would be.
 *  - A connection lives no longer than the session it was opened on: it is closed with 1008 when
 *    that session signs out or a password change ends it (closeSessionSockets, from the logout and
 *    password routes), when an end that committed while the upgrade was under way is found by the
 *    read of the session `open` makes (closeIfEnded), and when it ends. The end
 *    is watched by a timer per connection, armed for the session's end as last read, or for
 *    MAX_TIMER_MS when that is further off (a longer delay is past what setTimeout holds and would
 *    fire at once). When it fires the session is read again by id and afterSessionRead decides: a
 *    session renewed meanwhile (modules/auth/sessions.ts slides its end) re-arms the timer for its
 *    new end, one that is deleted or past its end closes the connection, and a read that fails
 *    retries only while the connection's known end is ahead. Another session of the same user
 *    keeps its connections.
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
  // the sign-in session the upgrade was signed in with, and when it ends
  sessionId: number;
  expiresAt: Date;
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

const isSession = (value: unknown): value is SignInSession =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'number' &&
  'expiresAt' in value &&
  value.expiresAt instanceof Date;

const authenticate =
  (allowedOrigins: Array<string>): NonNullable<WebSocketHandlers<WsData>['upgrade']> =>
  (request) => {
    // Browsers always send Origin; no Origin means a client that is no browser (see options.ts).
    if (!isAllowedOrigin(request.headers['origin'], allowedOrigins)) return false;
    const userId: unknown = request.state['userId'];
    const session: unknown = request.state['session'];
    return typeof userId === 'number' && isSession(session)
      ? { userId, sessionId: session.id, expiresAt: session.expiresAt }
      : rejectUpgrade(httpStatusCode.unauthorized, notSignedIn);
  };

// The longest delay setTimeout keeps; a longer one fires at once.
const MAX_TIMER_MS = 2 ** 31 - 1;
// RFC 6455 policy violation: the connection's session is over
const SESSION_ENDED = 1008;
// how soon a session read that failed (the database did not answer) is tried again
const RETRY_MS = 60_000;

// Every open connection, by the session it was signed in with, and each one's expiry timer.
const bySession = new Map<number, Set<WsSocket>>();
const expiryTimers = new Map<WsSocket, ReturnType<typeof setTimeout>>();

// How long to wait before reading the session again: until its end, but never longer than
// setTimeout holds. 0 means the end has passed.
export const msUntilCheck = (expiresAt: Date, now: number): number =>
  Math.min(Math.max(expiresAt.getTime() - now, 0), MAX_TIMER_MS);

const isTracked = (ws: WsSocket): boolean => bySession.get(ws.data.sessionId)?.has(ws) === true;

const checkIn = (ws: WsSocket, wait: number): void => {
  const timer = setTimeout(() => {
    recheck(ws).catch((error: unknown) => {
      log.error('websocket session check failed', error);
    });
  }, wait);
  // the timer alone never keeps the process running
  timer.unref();
  expiryTimers.set(ws, timer);
};

const closeEnded = (ws: WsSocket): void => {
  untrack(ws);
  ws.close(SESSION_ENDED, 'Session expired');
};

const armExpiry = (ws: WsSocket): void => {
  const wait = msUntilCheck(ws.data.expiresAt, Date.now());
  if (wait === 0) {
    closeEnded(ws);
    return;
  }
  checkIn(ws, wait);
};

// What a re-read of the session found: the live session, null when it is deleted or over, or the
// error the read failed with.
export type SessionRead = { session: SignInSession | null } | { error: unknown };

// What the expiry timer does once the re-read is in.
export type ExpiryStep =
  { kind: 'rearm'; expiresAt: Date } | { kind: 'close' } | { kind: 'retry'; wait: number };

/*
 * The decision when a connection's expiry timer fires, given the re-read, the end the connection
 * last knew and the time. A live session re-arms for its end as it now stands (later, when a
 * request renewed it); a session that is gone or over closes, even before the known end. A read
 * that failed keeps the connection only while the known end is still ahead, and looks again in
 * RETRY_MS or at that end, whichever is first; once the known end has passed it closes, so a
 * database that stays down cannot keep an expired session's socket open.
 */
export const afterSessionRead = (read: SessionRead, knownEnd: Date, now: number): ExpiryStep => {
  if ('error' in read) {
    const left = msUntilCheck(knownEnd, now);
    return left === 0 ? { kind: 'close' } : { kind: 'retry', wait: Math.min(left, RETRY_MS) };
  }
  const { session } = read;
  if (session === null || msUntilCheck(session.expiresAt, now) === 0) return { kind: 'close' };
  return { kind: 'rearm', expiresAt: session.expiresAt };
};

// The timer fired: read the session again and act on afterSessionRead. A connection untracked
// while the read was out (closed, or signed out) is left alone.
const recheck = async (ws: WsSocket): Promise<void> => {
  expiryTimers.delete(ws);
  const read: SessionRead = await liveSessionById(ws.data.sessionId).then(
    (session) => ({ session }),
    (error: unknown) => ({ error }),
  );
  if (!isTracked(ws)) return;
  const step = afterSessionRead(read, ws.data.expiresAt, Date.now());
  if (step.kind === 'close') {
    closeEnded(ws);
  } else if (step.kind === 'retry') {
    log.warn('websocket session re-read failed; trying again', 'error' in read ? read.error : null);
    checkIn(ws, step.wait);
  } else {
    ws.data.expiresAt = step.expiresAt;
    armExpiry(ws);
  }
};

const track = (ws: WsSocket): void => {
  const own = bySession.get(ws.data.sessionId) ?? new Set<WsSocket>();
  bySession.set(ws.data.sessionId, own);
  own.add(ws);
  armExpiry(ws);
};

const untrack = (ws: WsSocket): void => {
  clearTimeout(expiryTimers.get(ws));
  expiryTimers.delete(ws);
  const own = bySession.get(ws.data.sessionId);
  own?.delete(ws);
  if (own?.size === 0) bySession.delete(ws.data.sessionId);
};

/*
 * The session an upgrade was signed in with can end after the upgrade read it and before the
 * connection is tracked, and the closeSessionSockets of that end then finds nothing to close. So a
 * new connection reads its session once more after it is tracked: an end that commits after the
 * read is caught by closeSessionSockets, one that committed before it is caught here. A read that
 * fails leaves the connection to its expiry timer.
 */
const closeIfEnded = async (ws: WsSocket): Promise<void> => {
  const session = await liveSessionById(ws.data.sessionId).catch((error: unknown) => {
    log.warn('websocket session read on open failed; the expiry timer checks it later', error);
    return undefined;
  });
  if (session === null && isTracked(ws)) closeEnded(ws);
};

// Closes every connection opened on this session; the logout and password routes call it once the
// session is gone. Connections on the user's other sessions stay open.
export const closeSessionSockets = (sessionId: number): void => {
  for (const ws of bySession.get(sessionId) ?? []) {
    untrack(ws);
    ws.close(SESSION_ENDED, 'Signed out');
  }
};

// Must run before app.listen(). The path is the full path: app.group does not cover ws routes.
export const registerWsRoute = (
  app: YinzerFlow,
  { path, allowedOrigins, handlers }: WsRoute,
): void => {
  const bound: WsHandlers = {
    ...handlers,
    open: async (ws) => {
      // a connection that closed during the upgrade gets no close call to untrack it
      const opened = isOpen(ws);
      if (opened) track(ws);
      await handlers.open?.(ws);
      if (opened) await closeIfEnded(ws);
    },
    close: async (ws, code, reason) => {
      untrack(ws);
      await handlers.close?.(ws, code, reason);
    },
  };
  // upgrade last, so nothing in handlers can replace it
  app.ws<WsData>(path, { ...bound, upgrade: authenticate(allowedOrigins) });
};
