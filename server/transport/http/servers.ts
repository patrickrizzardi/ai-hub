import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { ServerView, SshSettingsView } from '../../../shared/validation/Server';
import {
  clearServerKey,
  createServer,
  deleteServer,
  findServer,
  listServers,
  setServerKey,
  updateServer,
} from '../../modules/hostAccess/servers';
import { findSshSettings, updateSshSettings } from '../../modules/hostAccess/sshSwitch';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /servers and /server-settings (shared/validation/Server.ts has every route and answer): the
 * caller's SSH servers, the one call that sets a server's private key, and the caller's SSH switch.
 * Every write answers the full row. No answer carries a key, only its public fingerprint; another
 * user's server answers 404 like one that does not exist. Errors of the hostAccess module map in
 * transport/errors.ts.
 */
export const registerServerRoutes = (api: RouteGroup): void => {
  api.get('/servers', async (ctx: AuthedContext): Promise<Array<ServerView>> =>
    listServers(ctx.state.userId),
  );

  api.post('/servers', async (ctx: AuthedContext): Promise<ServerView> => {
    const server = await createServer(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return server;
  });

  api.get('/servers/:id', async (ctx: AuthedContext): Promise<ServerView> =>
    findServer(ctx.state.userId, idParam(ctx)),
  );

  api.patch('/servers/:id', async (ctx: AuthedContext): Promise<ServerView> =>
    updateServer(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/servers/:id', async (ctx: AuthedContext): Promise<void> => {
    await deleteServer(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.put('/servers/:id/key', async (ctx: AuthedContext): Promise<ServerView> =>
    setServerKey(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/servers/:id/key', async (ctx: AuthedContext): Promise<ServerView> =>
    clearServerKey(ctx.state.userId, idParam(ctx)),
  );

  api.get('/server-settings', async (ctx: AuthedContext): Promise<SshSettingsView> =>
    findSshSettings(ctx.state.userId),
  );

  api.patch('/server-settings', async (ctx: AuthedContext): Promise<SshSettingsView> =>
    updateSshSettings(ctx.state.userId, ctx.request.body),
  );
};
