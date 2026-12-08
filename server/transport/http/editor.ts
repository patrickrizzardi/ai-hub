import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { EditorTicketView, EditorView } from '../../../shared/validation/Editor';
import { editors } from '../../modules/editor/editors';
import { editorSignIn } from '../../modules/editor/signIn';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /projects/:id/editor (shared/validation/Editor.ts has every route and answer): the project's one
 * editor, opened, read and stopped; attach, unlock and lock, which restart it with changed roots;
 * and the one-time sign-in ticket its frame is loaded with (modules/editor/signIn.ts), bound to the
 * session this request was signed in with. A route that starts the editor answers at once, 202
 * while it starts and 200 when it was ready already (or nothing needed restarting); its ready or
 * failed state, and any later stop the hub makes, arrive as an editor rowUpdated on the owner's
 * socket. The editor itself is served by the editor proxy on its own origin
 * (modules/editor/proxy.ts), never by these routes. Errors of the editor module map in
 * transport/errors.ts; another user's project answers 404.
 */

const answer = (ctx: AuthedContext, view: EditorView): EditorView => {
  ctx.response.setStatusCode(
    view.state === 'starting' ? httpStatusCode.accepted : httpStatusCode.ok,
  );
  return view;
};

export const registerEditorRoutes = (api: RouteGroup): void => {
  api.post('/projects/:id/editor', async (ctx: AuthedContext): Promise<EditorView> =>
    answer(ctx, await editors().open(ctx.state.userId, idParam(ctx))),
  );

  api.get('/projects/:id/editor', (ctx: AuthedContext): EditorView =>
    editors().statusOf(ctx.state.userId, idParam(ctx)),
  );

  api.delete('/projects/:id/editor', async (ctx: AuthedContext): Promise<EditorView> =>
    editors().stop(ctx.state.userId, idParam(ctx)),
  );

  api.post('/projects/:id/editor/ticket', (ctx: AuthedContext): EditorTicketView => {
    const { launchId, url } = editors().readyLaunch(ctx.state.userId, idParam(ctx));
    const ticket = editorSignIn().mint({
      userId: ctx.state.userId,
      launchId,
      hubSessionId: ctx.state.session.id,
    });
    ctx.response.setStatusCode(httpStatusCode.created);
    return { url: `${url}?ticket=${ticket}` };
  });

  api.post('/projects/:id/editor/attach', async (ctx: AuthedContext): Promise<EditorView> =>
    answer(ctx, await editors().attach(ctx.state.userId, idParam(ctx))),
  );

  api.post(
    '/projects/:id/editor/worktrees/:worktreeId/unlock',
    async (ctx: AuthedContext): Promise<EditorView> =>
      answer(
        ctx,
        await editors().unlock(ctx.state.userId, idParam(ctx), idParam(ctx, 'worktreeId')),
      ),
  );

  api.post(
    '/projects/:id/editor/worktrees/:worktreeId/lock',
    async (ctx: AuthedContext): Promise<EditorView> =>
      answer(ctx, await editors().lock(ctx.state.userId, idParam(ctx), idParam(ctx, 'worktreeId'))),
  );
};
