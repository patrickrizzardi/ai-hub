import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  deleteRule,
  findAllRules,
  findRule,
  findRuleAgents,
  saveRule,
  updateRule,
} from '../../modules/library/rules';
import { bulkRuleRolesPreview, bulkRuleRolesSave } from '../../modules/library/bulkItemRoles';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /rules: a thin layer. Each handler reads what the request carries, calls one module function,
 * and returns the row; the module validates the body, and anything thrown is turned into a
 * response by onError (transport/errors.ts). The user id goes into every module call on purpose: a
 * module function cannot be called without one, so no query can forget to scope by it. A save
 * returns the full row, token counts still null until the background measurement lands.
 */
export const registerRuleRoutes = (api: RouteGroup): void => {
  // ?projectId=<id> lists that project's rules, ?projectId=none the global ones
  api.get('/rules', async (ctx: AuthedContext) =>
    findAllRules(ctx.state.userId, ctx.request.query),
  );

  // Bulk edit of roles only (BulkItemRoles.ts): the review writes nothing, the save is all or
  // nothing. Registered before /rules/:id so "bulk" is never read as an id.
  api.post('/rules/bulk/preview', async (ctx: AuthedContext) =>
    bulkRuleRolesPreview(ctx.state.userId, ctx.request.body),
  );

  api.put('/rules/bulk', async (ctx: AuthedContext) => {
    const { rows } = await bulkRuleRolesSave(ctx.state.userId, ctx.request.body);
    return { rules: rows };
  });

  api.get('/rules/:id', async (ctx: AuthedContext) => findRule(ctx.state.userId, idParam(ctx)));

  api.get('/rules/:id/agents', async (ctx: AuthedContext) =>
    findRuleAgents(ctx.state.userId, idParam(ctx)),
  );

  api.post('/rules', async (ctx: AuthedContext) => {
    const rule = await saveRule(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return rule;
  });

  api.put('/rules/:id', async (ctx: AuthedContext) =>
    updateRule(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/rules/:id', async (ctx: AuthedContext) => {
    await deleteRule(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
