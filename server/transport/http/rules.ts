import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import { deleteRule, findRule, listRules } from '../../modules/library/rules';
import { saveRule } from '../../modules/library/save';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /rules: a thin layer. Each handler reads what the request carries, calls one module function,
 * and returns the row; the schema in saveRule validates the body, and anything thrown is turned
 * into a response by onError (transport/errors.ts). The user id goes into every module call on
 * purpose: a module function cannot be called without one, so no query can forget to scope by it.
 * A save returns the full row, token counts still null until the background measurement lands.
 */
export const registerRuleRoutes = (api: RouteGroup): void => {
  api.get('/rules', async (ctx: AuthedContext) =>
    (await listRules(ctx.state.userId)).map((rule) => rule.get({ plain: true })),
  );

  api.get('/rules/:id', async (ctx: AuthedContext) =>
    (await findRule(ctx.state.userId, idParam(ctx))).get({ plain: true }),
  );

  api.post('/rules', async (ctx: AuthedContext) => {
    const rule = await saveRule(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return rule.get({ plain: true });
  });

  api.put('/rules/:id', async (ctx: AuthedContext) =>
    (await saveRule(ctx.state.userId, ctx.request.body, idParam(ctx))).get({ plain: true }),
  );

  api.delete('/rules/:id', async (ctx: AuthedContext) => {
    await deleteRule(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
