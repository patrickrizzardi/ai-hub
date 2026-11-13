import type { RouteGroup } from 'yinzerflow';
import { unwrapHostAccess } from '../../modules/hostAccess/errors';
import { readAccess, replaceAccess, revokeAccess } from '../../modules/hostAccess/sshAccess';
import {
  changeRequestSetting,
  findRequestSetting,
} from '../../modules/sessions/sshAccessRequests';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /agents/:id/ssh-access (shared/validation/SshAccess.ts has every route and answer): what lets an
 * agent have the ssh tool. The signed-in user's own agents only; another user's agent answers 404.
 * PUT and DELETE act on the base grant (the Tools tab's tick and timer), DELETE .../layer on the
 * layer an access request made; every write answers the full row. `unwrapHostAccess` throws a
 * refusal for onError to turn into a response (transport/errors.ts).
 */
export const registerSshAccessRoutes = (api: RouteGroup): void => {
  api.get('/agents/:id/ssh-access', async (ctx: AuthedContext) =>
    unwrapHostAccess(await readAccess(ctx.state.userId, idParam(ctx))),
  );

  api.put('/agents/:id/ssh-access', async (ctx: AuthedContext) =>
    unwrapHostAccess(await replaceAccess(ctx.state.userId, idParam(ctx), 'base', ctx.request.body)),
  );

  api.delete('/agents/:id/ssh-access', async (ctx: AuthedContext) =>
    unwrapHostAccess(await revokeAccess(ctx.state.userId, idParam(ctx), 'base')),
  );

  api.delete('/agents/:id/ssh-access/layer', async (ctx: AuthedContext) =>
    unwrapHostAccess(await revokeAccess(ctx.state.userId, idParam(ctx), 'layer')),
  );

  // the owner's "Can ask for SSH access" switch for the agent; off withdraws its waiting requests
  api.get('/agents/:id/ssh-request-setting', async (ctx: AuthedContext) =>
    unwrapHostAccess(await findRequestSetting(ctx.state.userId, idParam(ctx))),
  );

  api.put('/agents/:id/ssh-request-setting', async (ctx: AuthedContext) =>
    unwrapHostAccess(
      await changeRequestSetting(ctx.state.userId, idParam(ctx), ctx.request.body),
    ),
  );
};
