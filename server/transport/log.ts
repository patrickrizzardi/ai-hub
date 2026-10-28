import { createLogger } from 'yinzerflow';
import type { LogLevel, Logger } from 'yinzerflow';

/*
 * The one logger of the transport layer: the library's own, so a line from a route, a hook, the
 * Dragonfly client or the framework all carry the same prefix, level filtering and format. The
 * app is handed this same logger (app.ts), which makes its own startup, error and access lines
 * come out through it as well.
 */

const levels: ReadonlyArray<LogLevel> = ['off', 'error', 'warn', 'info', 'debug'];

const configured = Bun.env['LOG_LEVEL'];

// LOG_LEVEL when it names a level, 'info' otherwise
export const logLevel: LogLevel = levels.find((l) => l === configured) ?? 'info';

export const log: Required<Logger> = createLogger({
  level: logLevel,
  prefix: 'HUB',
  personality: false,
});
