import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { ErrorResponseBody } from '../../../shared/validation/ErrorResponse';
import type {
  WorktreeChangesView,
  WorktreeCommitResult,
  WorktreeDiscardResult,
  WorktreePublishView,
  WorktreePullRequestResult,
  WorktreePushResult,
  WorktreeView,
} from '../../../shared/validation/Worktree';
import { changesOf, commitByOwner, discardByOwner } from '../../modules/worktrees/ownerChanges';
import { openPullByOwner, publishOf, pushByOwner } from '../../modules/worktrees/ownerPublish';
import { createByOwner } from '../../modules/worktrees/ownerCreate';
import { removeByOwner, UnsavedWork } from '../../modules/worktrees/ownerRemove';
import { findWorktrees } from '../../modules/worktrees/store';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /worktrees (shared/validation/Worktree.ts): the signed-in user's git worktrees, their sessions'
 * and their own, newest first; ?status=live (the default: active and needsAttention),
 * needsAttention, or all, a status outside those answering 400. POST /projects/:id/worktrees makes
 * one of the owner's own in that project (modules/worktrees/ownerCreate.ts), 201 with its view.
 * DELETE removes one the owner names (modules/worktrees/
 * ownerRemove.ts): unsaved work answers 409 with a lossToken to send back with the acknowledgement.
 * /worktrees/:id/changes, /commit and /discard are the owner's own git from the Editor's hub bar
 * (modules/worktrees/ownerChanges.ts): what is uncommitted, a commit of the files named, and a
 * discard of exactly the changes the list's token names.
 * /worktrees/:id/publish, /push and /pull-request are the owner's push of their own worktree's
 * branch and the pull request from it (modules/worktrees/ownerPublish.ts): where the branch stands
 * against GitHub, the push, and the pull request (201 when made, 200 when the branch had one open).
 * Later changes the hub makes (the reconcile pass marking one needsAttention or removing it) arrive
 * as a `worktree` rowUpdated on the user's socket.
 */
export const registerWorktreeRoutes = (api: RouteGroup): void => {
  api.get('/worktrees', async (ctx: AuthedContext): Promise<Array<WorktreeView>> =>
    findWorktrees(ctx.state.userId, ctx.request.query),
  );

  api.post('/projects/:id/worktrees', async (ctx: AuthedContext): Promise<WorktreeView> => {
    const made = await createByOwner(ctx.state.userId, idParam(ctx), ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return made;
  });

  api.delete(
    '/worktrees/:id',
    async (ctx: AuthedContext): Promise<WorktreeView | ErrorResponseBody> => {
      try {
        return await removeByOwner(ctx.state.userId, idParam(ctx), ctx.request.body);
      } catch (error) {
        if (!(error instanceof UnsavedWork)) throw error;
        ctx.response.setStatusCode(httpStatusCode.conflict);
        return { error: error.message, lossToken: error.lossToken, lost: error.lost };
      }
    },
  );

  api.get('/worktrees/:id/changes', async (ctx: AuthedContext): Promise<WorktreeChangesView> =>
    changesOf(ctx.state.userId, idParam(ctx)),
  );

  api.post('/worktrees/:id/commit', async (ctx: AuthedContext): Promise<WorktreeCommitResult> =>
    commitByOwner(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.post('/worktrees/:id/discard', async (ctx: AuthedContext): Promise<WorktreeDiscardResult> =>
    discardByOwner(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.get('/worktrees/:id/publish', async (ctx: AuthedContext): Promise<WorktreePublishView> =>
    publishOf(ctx.state.userId, idParam(ctx)),
  );

  api.post('/worktrees/:id/push', async (ctx: AuthedContext): Promise<WorktreePushResult> =>
    pushByOwner(ctx.state.userId, idParam(ctx)),
  );

  api.post(
    '/worktrees/:id/pull-request',
    async (ctx: AuthedContext): Promise<WorktreePullRequestResult> => {
      const { result, created } = await openPullByOwner(
        ctx.state.userId,
        idParam(ctx),
        ctx.request.body,
      );
      if (created) ctx.response.setStatusCode(httpStatusCode.created);
      return result;
    },
  );
};
