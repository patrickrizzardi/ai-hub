import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { ReactionList, ReactionView } from '../../../shared/validation/Reaction';
import {
  addReaction,
  listSessionReactions,
  removeReaction,
  retryReaction,
} from '../../modules/sessions/reactions/service';
import { reactionViewOf } from '../../modules/sessions/reactions/store';
import type { AuthedContext } from '../hooks/auth';

export const registerReactionRoutes = (api: RouteGroup): void => {
  api.get('/sessions/:id/reactions', async (ctx: AuthedContext): Promise<ReactionList> => {
    const rows = await listSessionReactions(ctx.state.userId, ctx.request.params?.['id'] ?? '');
    return { reactions: rows.map(reactionViewOf) };
  });

  api.post('/sessions/:id/reactions', async (ctx: AuthedContext): Promise<ReactionView> => {
    const { row, created } = await addReaction(
      ctx.state.userId,
      ctx.request.params?.['id'] ?? '',
      ctx.request.body,
    );
    if (created) ctx.response.setStatusCode(httpStatusCode.created);
    return reactionViewOf(row);
  });

  api.delete('/reactions/:id', async (ctx: AuthedContext): Promise<ReactionView> =>
    reactionViewOf(await removeReaction(ctx.state.userId, ctx.request.params?.['id'] ?? '')),
  );

  api.post('/reactions/:id/retry', async (ctx: AuthedContext): Promise<ReactionView> =>
    reactionViewOf(await retryReaction(ctx.state.userId, ctx.request.params?.['id'] ?? '')),
  );
};
