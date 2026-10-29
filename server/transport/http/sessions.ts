import type { RouteGroup } from 'yinzerflow';
import { findAllSessions, findSession } from '../../modules/sessions/sessions';
import { findTranscript } from '../../modules/sessions/transcript';
import type { Transcript } from '../../../shared/validation/Transcript';
import type { AuthedContext } from '../hooks/auth';

// /sessions: read only. A session is created by its first message on the websocket
// (modules/sessions/dispatch.ts), and this is where a client reloads what it missed while away:
// the conversation so far, in pages, at /sessions/:id/messages.
export const registerSessionRoutes = (api: RouteGroup): void => {
  api.get('/sessions', async (ctx: AuthedContext) => findAllSessions(ctx.state.userId));

  api.get('/sessions/:id', async (ctx: AuthedContext) =>
    findSession(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.get('/sessions/:id/messages', async (ctx: AuthedContext): Promise<Transcript> =>
    findTranscript(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
  );
};
