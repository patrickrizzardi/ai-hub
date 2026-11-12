import type { RouteGroup } from 'yinzerflow';
import type { NoteCleanupStarted, NoteCleanupView } from '../../../shared/validation/NoteCleanup';
import {
  approveCleanup,
  findCleanup,
  findCleanups,
  rejectCleanup,
} from '../../modules/notes/cleanups';
import { unwrapNote } from '../../modules/notes/errors';
import { startNotesCleanup } from '../../modules/sessions/noteCleanupStart';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /note-cleanups: the owner's notes cleanups (shared/validation/NoteCleanup.ts has the shapes and
 * the rules; modules/notes/cleanups.ts the store). Start answers the agent's cleanup session in a
 * project, the running one when there is one. The list is the Inbox's (`?status=open|decided|all`,
 * default open) and the detail one proposal; approve applies every change or none, and a proposal
 * whose notes changed answers 409 with `current`, the proposal as 'refused'; reject answers the
 * proposal, whose `sessionId` is the chat to open. Another user's proposal answers 404 like a
 * missing one. Approve takes the `proposedAt` of the proposal the owner read and answers 409 with
 * `current` when the agent replaced it since. Every route acts as the owner; the agent proposes through its hub tool.
 */
export const registerNoteCleanupRoutes = (api: RouteGroup): void => {
  api.post('/note-cleanups/start', async (ctx: AuthedContext): Promise<NoteCleanupStarted> =>
    startNotesCleanup(ctx.state.userId, ctx.request.body),
  );

  api.get('/note-cleanups', async (ctx: AuthedContext): Promise<Array<NoteCleanupView>> =>
    unwrapNote(await findCleanups(ctx.state.userId, ctx.request.query)),
  );

  api.get('/note-cleanups/:id', async (ctx: AuthedContext): Promise<NoteCleanupView> =>
    unwrapNote(await findCleanup(ctx.state.userId, idParam(ctx))),
  );

  api.post('/note-cleanups/:id/approve', async (ctx: AuthedContext): Promise<NoteCleanupView> =>
    unwrapNote(await approveCleanup(ctx.state.userId, idParam(ctx), ctx.request.body)),
  );

  api.post('/note-cleanups/:id/reject', async (ctx: AuthedContext): Promise<NoteCleanupView> =>
    unwrapNote(await rejectCleanup(ctx.state.userId, idParam(ctx))),
  );
};
