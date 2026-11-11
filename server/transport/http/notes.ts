import type { RouteGroup } from 'yinzerflow';
import { httpStatusCode } from 'yinzerflow';
import { findNoteBudgetUse, setProjectNoteBudget } from '../../modules/notes/budget';
import type { NoteResult } from '../../modules/notes/errors';
import {
  archiveNote,
  createNote,
  findNote,
  findNotes,
  restoreNote,
  updateNote,
} from '../../modules/notes/notes';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /notes: a thin layer for the owner's Notes page. Each handler reads what the request carries,
 * calls one module function and returns the row; the module validates the body and answers every
 * refusal as a value, which `unwrap` throws for onError to turn into a response
 * (transport/errors.ts). The user id goes into every module call on purpose: a module function
 * cannot be called without one, so a note that belongs to someone else is always a 404. A write
 * returns the full note, token counts still null where its text changed until the background
 * measurement lands, and every write also pushes the note to the owner's open clients as a
 * 'rowUpdated' message.
 */

// The value of a result, or throws its refusal. A 'failed' refusal throws what it holds (the
// database's own error), so onError logs it and answers with the fixed text.
const unwrap = <T>(result: NoteResult<T>): T => {
  if (result.ok) return result.value;
  const { error } = result;
  throw error.kind === 'failed' && error.cause !== undefined ? error.cause : error;
};

export const registerNoteRoutes = (api: RouteGroup): void => {
  // ?agentId=<id>, ?projectId=<id>|none, ?state=active|archived|all (default active)
  api.get('/notes', async (ctx: AuthedContext) =>
    unwrap(await findNotes(ctx.state.userId, ctx.request.query)),
  );

  // ?agentId=<id>&projectId=<id>|none. Registered before /notes/:id so "budget" is never an id.
  api.get('/notes/budget', async (ctx: AuthedContext) =>
    unwrap(await findNoteBudgetUse(ctx.state.userId, ctx.request.query)),
  );

  api.put('/notes/budget/projects/:projectId', async (ctx: AuthedContext) =>
    unwrap(
      await setProjectNoteBudget(ctx.state.userId, idParam(ctx, 'projectId'), ctx.request.body),
    ),
  );

  api.get('/notes/:id', async (ctx: AuthedContext) =>
    unwrap(await findNote(ctx.state.userId, idParam(ctx))),
  );

  api.post('/notes', async (ctx: AuthedContext) => {
    const note = unwrap(await createNote(ctx.state.userId, ctx.request.body));
    ctx.response.setStatusCode(httpStatusCode.created);
    return note;
  });

  api.put('/notes/:id', async (ctx: AuthedContext) =>
    unwrap(await updateNote(ctx.state.userId, idParam(ctx), ctx.request.body)),
  );

  api.post('/notes/:id/archive', async (ctx: AuthedContext) =>
    unwrap(await archiveNote(ctx.state.userId, idParam(ctx))),
  );

  api.post('/notes/:id/restore', async (ctx: AuthedContext) =>
    unwrap(await restoreNote(ctx.state.userId, idParam(ctx))),
  );
};
