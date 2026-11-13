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
  api.get('/servers', async (context: AuthedContext): Promise<Array<ServerView>> =>
    listServers(context.state.userId),
  );

  api.post('/servers', async (context: AuthedContext): Promise<ServerView> => {
    const server = await createServer(context.state.userId, context.request.body);
    context.response.setStatusCode(httpStatusCode.created);
    return server;
  });

  api.get('/servers/:id', async (context: AuthedContext): Promise<ServerView> =>
    findServer(context.state.userId, idParam(context)),
  );

  api.patch('/servers/:id', async (context: AuthedContext): Promise<ServerView> =>
    updateServer(context.state.userId, idParam(context), context.request.body),
  );

  api.delete('/servers/:id', async (context: AuthedContext): Promise<void> => {
    await deleteServer(context.state.userId, idParam(context));
    context.response.setStatusCode(httpStatusCode.noContent);
  });

  api.put('/servers/:id/key', async (context: AuthedContext): Promise<ServerView> =>
    setServerKey(context.state.userId, idParam(context), context.request.body),
  );

  api.delete('/servers/:id/key', async (context: AuthedContext): Promise<ServerView> =>
    clearServerKey(context.state.userId, idParam(context)),
  );

  api.get('/server-settings', async (context: AuthedContext): Promise<SshSettingsView> =>
    findSshSettings(context.state.userId),
  );

  api.patch('/server-settings', async (context: AuthedContext): Promise<SshSettingsView> =>
    updateSshSettings(context.state.userId, context.request.body),
  );
};
