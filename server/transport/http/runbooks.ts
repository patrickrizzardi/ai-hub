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
import { bulkRunbookRolesPreview, bulkRunbookRolesSave } from '../../modules/library/bulkItemRoles';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// /runbooks: the same shape as /rules (see rules.ts for how a handler is built).
export const registerRunbookRoutes = (api: RouteGroup): void => {
  // ?projectId=<id> lists that project's runbooks, ?projectId=none the global ones
  api.get('/runbooks', async (ctx: AuthedContext) =>
    findAllRunbooks(ctx.state.userId, ctx.request.query),
  );

  // Bulk edit of roles only (BulkItemRoles.ts): the review writes nothing, the save is all or
  // nothing. Registered before /runbooks/:id so "bulk" is never read as an id.
  api.post('/runbooks/bulk/preview', async (ctx: AuthedContext) =>
    bulkRunbookRolesPreview(ctx.state.userId, ctx.request.body),
  );

  api.put('/runbooks/bulk', async (ctx: AuthedContext) => {
    const { rows } = await bulkRunbookRolesSave(ctx.state.userId, ctx.request.body);
    return { runbooks: rows };
  });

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
