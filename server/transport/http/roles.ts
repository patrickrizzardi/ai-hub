import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  deleteRole,
  findAllRoles,
  findRole,
  renameRole,
  roleDeleteImpact,
  roleJoinPreview,
  saveRole,
} from '../../modules/library/roles';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// /roles: the same shape as /rules (see rules.ts for how a handler is built). A PUT renames: a role
// has nothing else to change. Its members are set from the other side, on the agent, rule or
// runbook (their roleIds). The two GETs under a role answer "what would this do" and write nothing.
export const registerRoleRoutes = (api: RouteGroup): void => {
  api.get('/roles', async (ctx: AuthedContext) =>
    (await findAllRoles(ctx.state.userId)).map((role) => role.get({ plain: true })),
  );

  api.get('/roles/:id', async (ctx: AuthedContext) =>
    (await findRole(ctx.state.userId, idParam(ctx))).get({ plain: true }),
  );

  api.get('/roles/:id/delete-impact', async (ctx: AuthedContext) =>
    roleDeleteImpact(ctx.state.userId, idParam(ctx)),
  );

  api.get('/roles/:id/join-preview', async (ctx: AuthedContext) =>
    roleJoinPreview(ctx.state.userId, idParam(ctx), ctx.request.query),
  );

  api.post('/roles', async (ctx: AuthedContext) => {
    const role = await saveRole(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return role.get({ plain: true });
  });

  api.put('/roles/:id', async (ctx: AuthedContext) =>
    (await renameRole(ctx.state.userId, idParam(ctx), ctx.request.body)).get({ plain: true }),
  );

  api.delete('/roles/:id', async (ctx: AuthedContext) => {
    await deleteRole(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
