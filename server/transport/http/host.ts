import type { RouteGroup } from 'yinzerflow';
import { findCommand, listCommands } from '../../modules/hostAccess/audit';
import { unwrapHostAccess } from '../../modules/hostAccess/errors';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /host: the per-user audit log of server access (modules/hostAccess/audit.ts; shared/validation/HostCommand.ts
 * has every route and answer). Read only: rows are written by the hub as an agent's host command
 * begins and ends. Each handler passes the signed-in user to the module, which lists only the
 * caller's commands and answers 404 to a command that is not the caller's; `unwrapHostAccess` throws
 * a refusal for onError to turn into a response (transport/errors.ts).
 */
export const registerHostRoutes = (api: RouteGroup): void => {
  // ?limit=<1-100>&before=<id>
  api.get('/host/commands', async (ctx: AuthedContext) =>
    unwrapHostAccess(await listCommands(ctx.state.userId, ctx.request.query)),
  );

  api.get('/host/commands/:id', async (ctx: AuthedContext) =>
    unwrapHostAccess(await findCommand(ctx.state.userId, idParam(ctx))),
  );
};
