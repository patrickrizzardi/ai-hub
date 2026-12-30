import type { RouteGroup } from 'yinzerflow';
import {
  findAllSessions,
  findChildren,
  findSession,
  findTree,
} from '../../modules/sessions/sessions';
import {
  findHandoverReceivers,
  handOverSession,
  takeBackSession,
} from '../../modules/sessions/handover';
import { requestHandOff } from '../../modules/sessions/handOff';
import { bulkRetireSessions } from '../../modules/sessions/bulkRetire';
import { editSession } from '../../modules/sessions/sessionEdit';
import { pinSessionAccount } from '../../modules/sessions/sessionAccount';
import { findSessionRequests } from '../../modules/sessions/requests';
import { findSessionContext } from '../../modules/sessions/sessionContext';
import { findChecklist } from '../../modules/sessions/checklist/checklist';
import { findSessionRuns } from '../../modules/sessions/runs';
import { findTranscript } from '../../modules/sessions/transcript';
import { findSuggestionTexts } from '../../modules/sessions/suggestionTexts';
import { registerSessionPullRoutes } from './sessionPulls';
import type { ContextBreakdown } from '../../../shared/validation/ContextBreakdown';
import type {
  HandoverReceivers,
  SessionBulkRetireResult,
  SessionTreeEntry,
  SessionView,
} from '../../../shared/validation/Session';
import type { SessionChecklist } from '../../../shared/validation/SessionChecklist';
import type { SessionRequests } from '../../../shared/validation/SessionRequest';
import type { SessionRuns } from '../../../shared/validation/Run';
import type { Transcript } from '../../../shared/validation/Transcript';
import type { SuggestionTexts } from '../../../shared/validation/SuggestionTexts';
import type { AuthedContext } from '../hooks/auth';

// /sessions: read only, but for the hand-over and the owner's edit (PATCH /sessions/:id renames or retires one). A session is created by its first message on the
// websocket (modules/sessions/dispatch.ts), and this is where a client reloads what it missed while
// away: the conversation so far, in pages, at /sessions/:id/messages. Every session view carries
// its state and its last run's outcome (shared/validation/Session.ts). /sessions?topLevel=true
// lists only the sessions the user started (no dispatched session, no verifier session), /sessions/:id/children the ones a session dispatched,
// and /sessions/:id/tree the session with everything below it and what each part cost.
// /sessions/:id/checklist lists the cards the session handed down (modules/sessions/checklist/),
// /sessions/:id/runs lists the session's runs and how each ended (modules/sessions/runs.ts), and
// /sessions/:id/requests its API requests with their prompt-cache numbers
// (modules/sessions/requests.ts), and /sessions/:id/context-breakdown what the session was sent
// before its conversation, the org chart text it was last given included
// (modules/sessions/sessionContext.ts). /sessions/:id/handover hands a session the user started to
// one of their agents' sessions (POST) and takes it back (DELETE), each answering the session's
// view, and /sessions/:id/handover-receivers lists the sessions it may go to
// (modules/sessions/handover.ts). POST /sessions/:id/hand-off asks the session to hand its work to a
// successor (modules/sessions/handOff.ts requestHandOff) and answers the session's own view, as no
// successor exists yet: it arrives later as the session's row updated with replacedBySessionId, over
// the websocket. PATCH /sessions/:id/account pins the session (and everything
// below it with no pin of its own) to one of the user's Claude accounts, or with null takes the pin
// off, answering the session's view (modules/sessions/sessionAccount.ts,
// shared/validation/Session.ts SessionAccountBodySchema).
const SESSIONS_TRUNCATED_HEADER = 'X-Sessions-Truncated';

export const registerSessionRoutes = (api: RouteGroup): void => {
  api.get('/sessions', async (ctx: AuthedContext): Promise<Array<SessionView>> => {
    const { sessions, truncated } = await findAllSessions(ctx.state.userId, ctx.request.query);
    if (truncated) ctx.response.addHeaders({ [SESSIONS_TRUNCATED_HEADER]: 'true' });
    return sessions;
  });

  api.get('/sessions/:id', async (ctx: AuthedContext): Promise<SessionView> =>
    findSession(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.patch('/sessions', async (ctx: AuthedContext): Promise<SessionBulkRetireResult> =>
    bulkRetireSessions(ctx.state.userId, ctx.request.body),
  );

  // rename and retire, the owner's own bookkeeping (modules/sessions/sessionEdit.ts)
  api.patch('/sessions/:id', async (ctx: AuthedContext): Promise<SessionView> =>
    editSession(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
  );

  api.patch('/sessions/:id/account', async (ctx: AuthedContext): Promise<SessionView> =>
    pinSessionAccount(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
  );

  api.get('/sessions/:id/children', async (ctx: AuthedContext): Promise<Array<SessionView>> =>
    findChildren(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.get('/sessions/:id/tree', async (ctx: AuthedContext): Promise<Array<SessionTreeEntry>> =>
    findTree(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.get('/sessions/:id/checklist', async (ctx: AuthedContext): Promise<SessionChecklist> =>
    findChecklist(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.get('/sessions/:id/messages', async (ctx: AuthedContext): Promise<Transcript> =>
    findTranscript(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
  );

  api.get('/sessions/:id/suggestion-texts', async (ctx: AuthedContext): Promise<SuggestionTexts> =>
    findSuggestionTexts(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
  );

  // the session's runs, newest first, in pages
  api.get('/sessions/:id/runs', async (ctx: AuthedContext): Promise<SessionRuns> =>
    findSessionRuns(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
  );

  api.get(
    '/sessions/:id/context-breakdown',
    async (ctx: AuthedContext): Promise<ContextBreakdown> =>
      findSessionContext(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.post('/sessions/:id/handover', async (ctx: AuthedContext): Promise<SessionView> =>
    handOverSession(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
  );

  api.delete('/sessions/:id/handover', async (ctx: AuthedContext): Promise<SessionView> =>
    takeBackSession(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.post('/sessions/:id/hand-off', async (ctx: AuthedContext): Promise<SessionView> => {
    const sessionId = ctx.request.params?.['id'] ?? '';
    await requestHandOff(ctx.state.userId, sessionId);
    return findSession(ctx.state.userId, sessionId);
  });

  api.get(
    '/sessions/:id/handover-receivers',
    async (ctx: AuthedContext): Promise<HandoverReceivers> =>
      findHandoverReceivers(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  // each API request of the session with its prompt-cache numbers, in pages
  api.get('/sessions/:id/requests', async (ctx: AuthedContext): Promise<SessionRequests> =>
    findSessionRequests(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
  );

  registerSessionPullRoutes(api);
};
