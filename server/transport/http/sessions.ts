import type { RouteGroup } from 'yinzerflow';
import { findAllSessions, findSession } from '../../modules/sessions/sessions';
import { findSessionRequests } from '../../modules/sessions/requests';
import { findTranscript } from '../../modules/sessions/transcript';
import type { SessionRequests } from '../../../shared/validation/SessionRequest';
import type { Transcript } from '../../../shared/validation/Transcript';
import type { AuthedContext } from '../hooks/auth';

// /sessions: read only. A session is created by its first message on the websocket
// (modules/sessions/dispatch.ts), and this is where a client reloads what it missed while away:
// the conversation so far, in pages, at /sessions/:id/messages. /sessions/:id/requests lists the
// session's API requests with their prompt-cache numbers (modules/sessions/requests.ts).
export const registerSessionRoutes = (api: RouteGroup): void => {
  api.get('/sessions', async (ctx: AuthedContext) => findAllSessions(ctx.state.userId));

  api.get('/sessions/:id', async (ctx: AuthedContext) =>
    findSession(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.get('/sessions/:id/messages', async (ctx: AuthedContext): Promise<Transcript> =>
    findTranscript(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
  );

  // each API request of the session with its prompt-cache numbers, in pages
  api.get('/sessions/:id/requests', async (ctx: AuthedContext): Promise<SessionRequests> =>
    findSessionRequests(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
  );
};
