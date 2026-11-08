import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { EditorTicketView, EditorView } from '../../../shared/validation/Editor';
import { editors } from '../../modules/editor/editors';
import { editorSignIn } from '../../modules/editor/signIn';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /projects/:id/editor (shared/validation/Editor.ts has every route and answer): opening a
 * worktree's editor, its state, stopping it, and the one-time sign-in ticket its frame is loaded
 * with (modules/editor/signIn.ts), bound to the session this request was signed in with. An open answers at once, 202 while the editor
 * starts and 200 when it was ready already; its ready or failed state, and any later stop the hub
 * makes, arrive as an editor rowUpdated on the owner's socket. The editor itself is served by the
 * editor proxy on its own origin (modules/editor/proxy.ts), never by these routes. Errors of the
 * editor module map in transport/errors.ts; another user's project or worktree answers 404.
 */
export const registerEditorRoutes = (api: RouteGroup): void => {
  api.post('/projects/:id/editor', async (ctx: AuthedContext): Promise<EditorView> => {
    const view = await editors().open(ctx.state.userId, idParam(ctx), ctx.request.body);
    ctx.response.setStatusCode(
      view.state === 'starting' ? httpStatusCode.accepted : httpStatusCode.ok,
    );
    return view;
  });

  api.get('/projects/:id/editor/:worktreeId', (ctx: AuthedContext): EditorView =>
    editors().statusOf(ctx.state.userId, idParam(ctx), idParam(ctx, 'worktreeId')),
  );

  api.post('/projects/:id/editor/:worktreeId/ticket', (ctx: AuthedContext): EditorTicketView => {
    const { launchId, url } = editors().readyLaunch(
      ctx.state.userId,
      idParam(ctx),
      idParam(ctx, 'worktreeId'),
    );
    const ticket = editorSignIn().mint({
      userId: ctx.state.userId,
      launchId,
      hubSessionId: ctx.state.session.id,
    });
    ctx.response.setStatusCode(httpStatusCode.created);
    return { url: `${url}?ticket=${ticket}` };
  });

  api.delete('/projects/:id/editor/:worktreeId', async (ctx: AuthedContext): Promise<EditorView> =>
    editors().stop(ctx.state.userId, idParam(ctx), idParam(ctx, 'worktreeId')),
  );
};
