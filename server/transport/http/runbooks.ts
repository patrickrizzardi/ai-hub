import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  deleteRunbook,
  findAllRunbooks,
  findRunbook,
  findRunbookAgents,
  saveRunbook,
  updateRunbook,
} from '../../modules/library/runbooks';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// /runbooks: the same shape as /rules (see rules.ts for how a handler is built).
export const registerRunbookRoutes = (api: RouteGroup): void => {
  api.get('/runbooks', async (ctx: AuthedContext) => findAllRunbooks(ctx.state.userId));

  api.get('/runbooks/:id', async (ctx: AuthedContext) =>
    findRunbook(ctx.state.userId, idParam(ctx)),
  );

  api.get('/runbooks/:id/agents', async (ctx: AuthedContext) =>
    findRunbookAgents(ctx.state.userId, idParam(ctx)),
  );

  api.post('/runbooks', async (ctx: AuthedContext) => {
    const runbook = await saveRunbook(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return runbook;
  });

  api.put('/runbooks/:id', async (ctx: AuthedContext) =>
    updateRunbook(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/runbooks/:id', async (ctx: AuthedContext) => {
    await deleteRunbook(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
