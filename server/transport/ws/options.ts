import { log } from '../log';

/*
 * WS_ALLOWED_ORIGINS: the origins a browser may open the hub's websockets from, a comma-separated
 * list of exact origins (scheme, host and port, no trailing slash), for example
 * `http://localhost:5173,https://hub.example.com`. Matching ignores case.
 *
 * It fails closed. Unset or empty, every websocket upgrade is refused: the library would read an
 * empty list as "allow every origin", so the registration helper (register.ts) refuses on its own
 * instead. A request with no Origin header is refused too, so a non-browser client must send one.
 */
export const readAllowedOrigins = (): Array<string> => {
  const origins = (Bun.env['WS_ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((origin) => origin.trim().toLowerCase())
    .filter((origin) => origin !== '');
  if (origins.length === 0) {
    log.warn('WS_ALLOWED_ORIGINS is not set: every websocket connection will be refused');
  }
  return origins;
};

// How many messages one connection may send in a window. A chat client sends a handful a minute;
// past the cap the library closes the connection with 1008.
const MESSAGES_PER_WINDOW = 30;
const WINDOW_SECONDS = 10;

// The app's websocket settings (app.ts). The library checks the origin list itself once it is not
// empty, and limits each connection's message rate; neither the global rate limiter nor any HTTP
// hook ever sees websocket traffic.
export const websocketOptions = (
  allowedOrigins: Array<string>,
): {
  allowedOrigins: Array<string>;
  messageRateLimit: { enabled: boolean; maxMessages: number; window: number };
} => ({
  allowedOrigins,
  messageRateLimit: { enabled: true, maxMessages: MESSAGES_PER_WINDOW, window: WINDOW_SECONDS },
});
