import { YinzerFlow, httpStatusCode } from 'yinzerflow';
import type { ErrorResponseBody } from '../../shared/validation/ErrorResponse';
import { isExpectedError, toErrorResponse } from './errors';
import { registerHooks } from './hooks';
import { registerRoutes } from './http/routes';
import { log, logLevel } from './log';
import { createRateLimitClient } from './redis';

/*
 * The configured server, not yet listening. What the library already does is configuration here
 * and not code: security headers, body parsing limits, request ids, IP handling and the rate
 * limiter (counters kept in Dragonfly). What it cannot know is ours: who the caller is
 * (hooks/auth.ts), what a thrown error means (errors.ts) and which routes exist.
 *
 * Not turned on yet, each until something needs it: CORS (no browser client yet), the cookie
 * parser (no login yet), and the websocket route.
 */
export const createApp = async (): Promise<YinzerFlow> => {
  const app = new YinzerFlow({
    port: Number(Bun.env['PORT'] ?? 3200),
    // inside the container; compose publishes the port on 127.0.0.1 only
    host: '0.0.0.0',
    // the library's own logging, through the transport's one logger; one access-log line per
    // request, and a warning when a request is slow or the rate limiter blocks one
    logging: {
      level: logLevel,
      prefix: 'HUB',
      personality: false,
      requests: true,
      logger: log,
      diagnostics: { slowRequests: '1s', rateLimits: true },
    },
    rateLimit: {
      // explicit on purpose: YinzerFlow 0.8.0 only builds its limiter when `enabled` is true, so
      // leaving it out (the documented "on by default") means no limiting at all
      enabled: true,
      window: '1m',
      max: Number(Bun.env['RATE_LIMIT_MAX'] ?? 300),
      // the library's default body is { success, message }; every error body here is ErrorResponseBody
      handler: (ctx): ErrorResponseBody => {
        ctx.response.setStatusCode(httpStatusCode.tooManyRequests);
        return { error: 'Too many requests' };
      },
      store: {
        type: 'redis',
        client: await createRateLimitClient(),
        keyPrefix: 'hub:rate_limit:',
      },
    },
  });

  app.onError((ctx, error) => {
    if (!isExpectedError(error)) {
      log.error(`${ctx.request.method} ${ctx.request.path} failed`, error);
    }
    const { status, body } = toErrorResponse(error);
    ctx.response.setStatusCode(status);
    return body;
  });

  app.onNotFound((ctx): ErrorResponseBody => {
    ctx.response.setStatusCode(httpStatusCode.notFound);
    return { error: 'Not found' };
  });

  registerHooks(app);
  registerRoutes(app);
  return app;
};
