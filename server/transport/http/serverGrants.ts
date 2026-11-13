import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  createGrant,
  listGrants,
  revokeGrant,
  setGrantLevel,
} from '../../modules/hostAccess/serverGrants';
import type { ServerGrantView } from '../../../shared/validation/ServerGrant';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /agents/:agentId/server-grants and /server-grants/:id: the user's grants of their servers to their
 * agents (modules/hostAccess/serverGrants.ts, shared/validation/ServerGrant.ts), what the agent's
 * Tools tab drives. Every answer is the full grant row; another user's agent, server, card, plan or
 * grant answers 404, as a missing one does.
 *
 *  GET    /agents/:agentId/server-grants  the agent's grants that are not revoked, each with its status
 *  POST   /agents/:agentId/server-grants  grant access (ServerGrantInputSchema); replaces a live grant
 *                                         for the same server; 201
 *  PATCH  /server-grants/:id              {level} switches observe and admin, the timer unchanged
 *  DELETE /server-grants/:id              revokes it; answers the row, revoked
 */
export const registerServerGrantRoutes = (api: RouteGroup): void => {
  api.get(
    '/agents/:agentId/server-grants',
    async (ctx: AuthedContext): Promise<Array<ServerGrantView>> =>
      listGrants(ctx.state.userId, idParam(ctx, 'agentId')),
  );

  api.post('/agents/:agentId/server-grants', async (ctx: AuthedContext) => {
    const grant = await createGrant(ctx.state.userId, idParam(ctx, 'agentId'), ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return grant;
  });

  api.patch('/server-grants/:id', async (ctx: AuthedContext) =>
    setGrantLevel(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/server-grants/:id', async (ctx: AuthedContext) =>
    revokeGrant(ctx.state.userId, idParam(ctx)),
  );
};
