import type { RouteGroup } from 'yinzerflow';
import { httpStatusCode } from 'yinzerflow';
import {
  findNoteBudgetOverview,
  findNoteBudgetUse,
  setProjectNoteBudget,
} from '../../modules/notes/budget';
import { unwrapNote } from '../../modules/notes/errors';
import {
  archiveNote,
  createNote,
  findNote,
  findNotes,
  restoreNote,
  updateNote,
} from '../../modules/notes/notes';
import type { NoteEditor } from '../../../shared/validation/Note';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /notes: a thin layer for the owner's Notes page. Each handler reads what the request carries,
 * calls one module function and returns the row; the module validates the body and answers every
 * refusal as a value, which `unwrapNote` throws for onError to turn into a response
 * (transport/errors.ts). The user id goes into every module call on purpose: a module function
 * cannot be called without one, so a note that belongs to someone else is always a 404. A write
 * returns the full note, token counts still null where its text changed until the background
 * measurement lands, and every write also pushes the note to the owner's open clients as a
 * 'rowUpdated' message.
 */

// Every write on these routes is the signed-in owner's; the Notes page has no reason field, so an
// archive here records the owner and no reason.
const OWNER: NoteEditor = { kind: 'owner' };

export const registerNoteRoutes = (api: RouteGroup): void => {
  // ?agentId=<id>, ?projectId=<id>|none, ?state=active|archived|all (default active), and the
  // page: ?limit=<1-200, default 50>&before=<id>; the answer is a NotePage, newest first
  api.get('/notes', async (ctx: AuthedContext) =>
    unwrapNote(await findNotes(ctx.state.userId, ctx.request.query)),
  );

  // ?agentId=<id>&projectId=<id>|none. Registered before /notes/:id so "budget" is never an id.
  api.get('/notes/budget', async (ctx: AuthedContext) =>
    unwrapNote(await findNoteBudgetUse(ctx.state.userId, ctx.request.query)),
  );

  // every agent of the caller in each project and in none. Registered before /notes/:id too.
  api.get('/notes/budget/overview', async (ctx: AuthedContext) =>
    unwrapNote(await findNoteBudgetOverview(ctx.state.userId)),
  );

  api.put('/notes/budget/projects/:projectId', async (ctx: AuthedContext) =>
    unwrapNote(
      await setProjectNoteBudget(ctx.state.userId, idParam(ctx, 'projectId'), ctx.request.body),
    ),
  );

  api.get('/notes/:id', async (ctx: AuthedContext) =>
    unwrapNote(await findNote(ctx.state.userId, idParam(ctx))),
  );

  api.post('/notes', async (ctx: AuthedContext) => {
    const note = unwrapNote(await createNote(ctx.state.userId, ctx.request.body, OWNER));
    ctx.response.setStatusCode(httpStatusCode.created);
    return note;
  });

  api.put('/notes/:id', async (ctx: AuthedContext) =>
    unwrapNote(await updateNote(ctx.state.userId, idParam(ctx), ctx.request.body, OWNER)),
  );

  api.post('/notes/:id/archive', async (ctx: AuthedContext) =>
    unwrapNote(await archiveNote(ctx.state.userId, idParam(ctx), { editor: OWNER, reason: null })),
  );

  api.post('/notes/:id/restore', async (ctx: AuthedContext) =>
    unwrapNote(await restoreNote(ctx.state.userId, idParam(ctx), OWNER)),
  );
};
