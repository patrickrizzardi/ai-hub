import { YinzerFlow, httpStatusCode } from 'yinzerflow';
import type { Context } from 'yinzerflow';
import type { ErrorResponseBody } from '../../shared/validation/ErrorResponse';
import { watchLiveAgents } from '../modules/library/agentStatus';
import { watchProjectRules } from '../modules/rulesSync/trigger';
import { setHubRowUpdatePublisher, setRowUpdatePublisher } from '../modules/library/rowUpdated';
import { watchTaskBoard } from '../modules/sessions/boardWake';
import { watchSshAccessEnds } from '../modules/sessions/sshAccessBoardEnds';
import { setFollowDispatched, setHubAttach } from '../modules/sessions/dispatch';
import { handOffSession } from '../modules/sessions/handOff';
import { setHandOffSession } from '../modules/sessions/hubHandOff';
import { watchSessions } from '../modules/sessions/sessions';
import { trustedProxy } from './clientAddress';
import { isExpectedError, toErrorResponse } from './errors';
import { registerHooks } from './hooks';
import { registerRoutes } from './http/routes';
import { log, logLevel } from './log';
import { createRateLimitClient } from './redis';
import { readAllowedOrigins, websocketOptions } from './ws/options';
import {
  followDispatched,
  HUB_CHANNEL,
  registerSessionSocket,
  sessionEmit,
  userChannel,
} from './ws/sessions';

/*
 * The configured server, not yet listening. What the library already does is configuration here
 * and not code: security headers, body parsing limits, request ids, the cookie parser and the rate
 * limiter (counters kept in Dragonfly). What it cannot know is ours: who the caller is
 * (hooks/auth.ts), which client a request counts under behind the LAN proxy (clientAddress.ts),
 * which origins may change anything (hooks/origin.ts), what a thrown error means
 * (errors.ts) and which routes exist. A websocket upgrade passes the same global hooks, so
 * requireUser refuses an unsigned one; websocket routes are registered through ws/register.ts only,
 * which refuses an upgrade the hook did not sign in.
 *
 * The cookie parser has no secret: the one cookie the hub sets, the session cookie, holds a random
 * token that only a lookup proves (modules/auth/sessions.ts), so a signature would add nothing. CORS
 * stays off: the browser reaches the API through the client's own origin.
 */

export interface AppOptions {
  // bcrypt's cost (modules/auth/users.ts BCRYPT_COST unless given); the tests hash at a low one
  bcryptCost?: number;
  // where the rate limiters' counters live in Dragonfly; a test file gives one of its own so its
  // counts never meet another file's
  rateLimitKeyPrefix?: string;
  // the sign-up and sign-in limit per client a minute (transport/http/auth.ts ATTEMPTS_PER_MINUTE)
  authAttemptsPerMinute?: number;
  // the name of the proxy whose X-Forwarded-For names the client (transport/clientAddress.ts); main.ts
  // passes HUB_TRUSTED_PROXY_HOST, and left out nothing is trusted
  trustedProxyHost?: string;
}

export const createApp = async (options: AppOptions = {}): Promise<YinzerFlow> => {
  const allowedOrigins = readAllowedOrigins();
  const rateLimitStore = {
    type: 'redis' as const,
    client: await createRateLimitClient(),
    keyPrefix: options.rateLimitKeyPrefix ?? 'hub:rate_limit:',
  };
  const proxy = trustedProxy(options.trustedProxyHost);
  // the first lookup answers (or gives up after LOOKUP_TIMEOUT_MS) before the first request, so a
  // running proxy is trusted from the start
  await proxy.refresh();
  const keyOf = (ctx: Context): string =>
    proxy.keyOf(ctx.request.ipAddress, ctx.request.headers['x-forwarded-for']);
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
      window: '1m',
      max: Number(Bun.env['RATE_LIMIT_MAX'] ?? 300),
      // the library's default body is { success, message }; every error body here is ErrorResponseBody
      handler: (ctx): ErrorResponseBody => {
        ctx.response.setStatusCode(httpStatusCode.tooManyRequests);
        return { error: 'Too many requests' };
      },
      store: rateLimitStore,
      keyGenerator: keyOf,
    },
    // request.ipAddress is always the socket peer: the one reading of X-Forwarded-For is keyOf's,
    // which trusts the proxy by name. The library warns at start that the list is empty; that is
    // this choice, not a missing setting
    ipSecurity: { trustedProxies: [] },
    cookieParser: { enabled: true },
    websocket: websocketOptions(allowedOrigins),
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

  registerHooks(app, allowedOrigins);
  registerRoutes(app, {
    store: rateLimitStore,
    keyOf,
    ...(options.bcryptCost === undefined ? {} : { bcryptCost: options.bcryptCost }),
    ...(options.authAttemptsPerMinute === undefined
      ? {}
      : { attemptsPerMinute: options.authAttemptsPerMinute }),
  });
  registerSessionSocket(app, allowedOrigins);
  // what modules push after a response (a token count, a finished clone, a flow between two
  // sessions) goes to the owner's connections, all of them
  setRowUpdatePublisher(
    (userId, message) => {
      app.publish(userChannel(userId), JSON.stringify(message));
    },
    (userId) => app.subscriberCount(userChannel(userId)) > 0,
  );
  // and what is the hub's rather than one user's (the services' rows) to every connection
  setHubRowUpdatePublisher((message) => {
    app.publish(HUB_CHANNEL, JSON.stringify(message));
  });
  // a run the hub starts itself, for a session no connection has run since the hub started (a
  // hand-over's note, a wake-up, a question), publishes to the session's channel all the same
  setHubAttach((sessionId) => sessionEmit(app, sessionId));
  // a session an agent dispatches is followed by whoever follows that agent's session
  setFollowDispatched(followDispatched);
  // a session an agent hands off with hand_off (see sessions/hubHandOff.ts for why it is set here)
  setHandOffSession(handOffSession);
  // an agent going live or idle is pushed the same way
  watchLiveAgents();
  // and a session whose run opens or closes
  watchSessions();
  // and the task board's watches and its end-of-task gate
  watchTaskBoard();
  // and the SSH access that ends with a card or plan
  watchSshAccessEnds();
  // and the sync of a project's rules with its repository after each rule write
  watchProjectRules();
  return app;
};
