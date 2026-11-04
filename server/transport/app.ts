import { YinzerFlow, httpStatusCode } from 'yinzerflow';
import type { ErrorResponseBody } from '../../shared/validation/ErrorResponse';
import { watchLiveAgents } from '../modules/library/agentStatus';
import { setHubRowUpdatePublisher, setRowUpdatePublisher } from '../modules/library/rowUpdated';
import { rerunInterrupted, watchCheckRuns } from '../modules/checks/runner';
import { watchTaskBoard } from '../modules/sessions/boardWake';
import { setLeadStarter } from '../modules/planning/wake';
import { setFollowDispatched, setHubAttach } from '../modules/sessions/dispatch';
import { startLeadSession } from '../modules/sessions/leadStart';
import { watchSessions } from '../modules/sessions/sessions';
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
 * and not code: security headers, body parsing limits, request ids, IP handling and the rate
 * limiter (counters kept in Dragonfly). What it cannot know is ours: who the caller is
 * (hooks/auth.ts), what a thrown error means (errors.ts) and which routes exist. A websocket upgrade
 * passes the same global hooks, so requireUser refuses an unsigned one; websocket routes are
 * registered through ws/register.ts only, which authenticates each upgrade again on its own.
 *
 * Not turned on yet, each until something needs it: CORS (no browser client yet) and the cookie
 * parser (no login yet).
 */
export const createApp = async (): Promise<YinzerFlow> => {
  const allowedOrigins = readAllowedOrigins();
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
      store: {
        type: 'redis',
        client: await createRateLimitClient(),
        keyPrefix: 'hub:rate_limit:',
      },
    },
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

  registerHooks(app);
  registerRoutes(app);
  registerSessionSocket(app, allowedOrigins);
  // what modules push after a response (a token count, a finished clone, a flow between two
  // sessions) goes to the owner's connections, all of them
  setRowUpdatePublisher((userId, message) => {
    app.publish(userChannel(userId), JSON.stringify(message));
  });
  // and what is the hub's rather than one user's (the services' rows) to every connection
  setHubRowUpdatePublisher((message) => {
    app.publish(HUB_CHANNEL, JSON.stringify(message));
  });
  // a run the hub starts itself, for a session no connection has run since the hub started (a
  // hand-over's note, a wake-up, a question), publishes to the session's channel all the same
  setHubAttach((sessionId) => sessionEmit(app, sessionId));
  // a lead whose confirmation card has no session to wake is started one
  setLeadStarter(startLeadSession);
  // a session an agent dispatches is followed by whoever follows that agent's session
  setFollowDispatched(followDispatched);
  // an agent going live or idle is pushed the same way
  watchLiveAgents();
  // and a session whose run opens or closes
  watchSessions();
  // and the task board's watches and its end-of-task gate
  watchTaskBoard();
  // and the acceptance check runs a move to done starts (modules/checks/runner.ts), the ones the
  // last hub process left running first
  watchCheckRuns();
  const rerun = await rerunInterrupted();
  if (rerun > 0) {
    console.warn(`Running ${rerun} acceptance check run(s) the last hub process left open`);
  }
  return app;
};
