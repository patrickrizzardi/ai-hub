import type { RouteGroup } from 'yinzerflow';
import { findAllSessions, findSession } from '../../modules/sessions/sessions';
import type { AuthedContext } from '../hooks/auth';

// /sessions: read only. A session is created by its first message on the websocket
// (modules/sessions/dispatch.ts), and this is where a client reloads what it missed while away.
export const registerSessionRoutes = (api: RouteGroup): void => {
  api.get('/sessions', async (ctx: AuthedContext) => findAllSessions(ctx.state.userId));

  api.get('/sessions/:id', async (ctx: AuthedContext) =>
    findSession(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );
};
