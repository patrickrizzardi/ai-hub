import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { ErrorResponseBody } from '../../../shared/validation/ErrorResponse';
import type { WorktreeView } from '../../../shared/validation/Worktree';
import { removeByOwner, UnsavedWork } from '../../modules/worktrees/ownerRemove';
import { findWorktrees } from '../../modules/worktrees/store';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /worktrees (shared/validation/Worktree.ts): the signed-in user's sessions' git worktrees, newest
 * first; ?status=live (the default: active and needsAttention), needsAttention, or all, a status
 * outside those answering 400. DELETE removes one the owner names (modules/worktrees/
 * ownerRemove.ts): unsaved work answers 409 with a lossToken to send back with the acknowledgement.
 * Later changes the hub makes (the reconcile pass marking one needsAttention or removing it) arrive
 * as a `worktree` rowUpdated on the user's socket.
 */
export const registerWorktreeRoutes = (api: RouteGroup): void => {
  api.get('/worktrees', async (ctx: AuthedContext): Promise<Array<WorktreeView>> =>
    findWorktrees(ctx.state.userId, ctx.request.query),
  );

  api.delete(
    '/worktrees/:id',
    async (ctx: AuthedContext): Promise<WorktreeView | ErrorResponseBody> => {
      try {
        return await removeByOwner(ctx.state.userId, idParam(ctx), ctx.request.body);
      } catch (error) {
        if (!(error instanceof UnsavedWork)) throw error;
        ctx.response.setStatusCode(httpStatusCode.conflict);
        return { error: error.message, lossToken: error.lossToken };
      }
    },
  );
};
