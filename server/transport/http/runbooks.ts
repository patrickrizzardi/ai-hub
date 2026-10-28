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
  api.get('/runbooks', async (ctx: AuthedContext) =>
    (await findAllRunbooks(ctx.state.userId)).map((runbook) => runbook.get({ plain: true })),
  );

  api.get('/runbooks/:id', async (ctx: AuthedContext) =>
    (await findRunbook(ctx.state.userId, idParam(ctx))).get({ plain: true }),
  );

  api.get('/runbooks/:id/agents', async (ctx: AuthedContext) =>
    findRunbookAgents(ctx.state.userId, idParam(ctx)),
  );

  api.post('/runbooks', async (ctx: AuthedContext) => {
    const runbook = await saveRunbook(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return runbook.get({ plain: true });
  });

  api.put('/runbooks/:id', async (ctx: AuthedContext) =>
    (await updateRunbook(ctx.state.userId, idParam(ctx), ctx.request.body)).get({ plain: true }),
  );

  api.delete('/runbooks/:id', async (ctx: AuthedContext) => {
    await deleteRunbook(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
