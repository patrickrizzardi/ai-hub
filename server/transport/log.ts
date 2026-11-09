import { createLogger } from 'yinzerflow';
import type { LogLevel, Logger } from 'yinzerflow';

/*
 * The one logger of the transport layer: the library's own, so a line from a route, a hook, the
 * Dragonfly client or the framework all carry the same prefix, level filtering and format. The
 * app is handed this same logger (app.ts), which makes its own startup, error and access lines
 * come out through it as well.
 *
 * A failed Sequelize query carries its bind values on the error (`parameters`, on the error and on
 * the driver's error under `original` and `parent`), and the logger prints every property of an
 * error it is given. Those values can be a password hash or a secret, so every line's errors have
 * them replaced before it is written; the SQL itself, with its $1 placeholders, still prints.
 */

const levels: ReadonlyArray<LogLevel> = ['off', 'error', 'warn', 'info', 'debug'];

const configured = Bun.env['LOG_LEVEL'];

// LOG_LEVEL when it names a level, 'info' otherwise
export const logLevel: LogLevel = levels.find((l) => l === configured) ?? 'info';

const written = createLogger({ level: logLevel, prefix: 'HUB', personality: false });

const REDACTED = '[bind values not logged]';

export const withoutBindValues = (value: unknown): unknown => {
  if (!(value instanceof Error)) return value;
  const wrapped = value as Error & { original?: unknown; parent?: unknown };
  for (const error of [wrapped, wrapped.original, wrapped.parent]) {
    if (typeof error === 'object' && error !== null && 'parameters' in error) {
      error.parameters = REDACTED;
    }
  }
  return value;
};

const redacting =
  (line: (...args: Array<unknown>) => void) =>
  (...args: Array<unknown>): void => {
    line(...args.map(withoutBindValues));
  };

export const log: Required<Logger> = {
  info: redacting(written.info),
  warn: redacting(written.warn),
  error: redacting(written.error),
  debug: redacting(written.debug),
};
