import { log } from '../log';

/*
 * WS_ALLOWED_ORIGINS: the origins a browser may open the hub's websockets from, and send any request
 * that changes something from (hooks/origin.ts), a comma-separated list of exact origins (scheme,
 * host and port, no trailing slash), for example `http://localhost:5173,https://hub.example.com`.
 * Matching ignores case.
 *
 * It fails closed. Unset or empty, every browser upgrade is refused, by the library and by the
 * registration helper (register.ts) alike, and so is every browser's write. An upgrade or a write
 * with no Origin header is let through: browsers always send Origin on a websocket handshake and on
 * every request but a GET or HEAD, and an Origin check only stops a foreign web page from using a visitor's
 * cookies. A client without one (curl, a bot, a backend) is no browser, carries no one's cookies and
 * could send any Origin it liked, and it still has to be signed in.
 */
export const readAllowedOrigins = (): Array<string> => {
  const origins = (Bun.env['WS_ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((origin) => origin.trim().toLowerCase())
    .filter((origin) => origin !== '');
  if (origins.length === 0) {
    log.warn(
      'WS_ALLOWED_ORIGINS is not set: websocket connections and writes from a browser will be refused',
    );
  }
  return origins;
};

// The rule above, for one request's Origin header: none passes, any other must be on the list
// (lowercased, as readAllowedOrigins gives it), compared whole and ignoring case. The websocket
// upgrade (register.ts) and the write check (hooks/origin.ts) both ask this.
export const isAllowedOrigin = (
  origin: string | undefined,
  allowedOrigins: ReadonlyArray<string>,
): boolean => origin === undefined || allowedOrigins.includes(origin.toLowerCase());

// How many messages one connection may send in a window. A chat client sends a handful a minute,
// plus its subscribes on each open, which carry up to SUBSCRIBE_BATCH_MAX sessions each
// (shared/validation/Socket.ts) so that following a big tree stays a few messages; past the cap
// the library closes the connection with 1008 "Message rate limit exceeded".
const MESSAGES_PER_WINDOW = 30;
const WINDOW_SECONDS = 10;

// The app's websocket settings (app.ts). The library checks the origin list itself once it is not
// empty, after the global hooks, and limits each connection's message rate. An upgrade is an HTTP
// request to the global rate limiter and hooks; the messages after it reach neither.
export const websocketOptions = (
  allowedOrigins: Array<string>,
): {
  allowedOrigins: Array<string>;
  messageRateLimit: { enabled: boolean; maxMessages: number; window: number };
} => ({
  allowedOrigins,
  messageRateLimit: { enabled: true, maxMessages: MESSAGES_PER_WINDOW, window: WINDOW_SECONDS },
});
