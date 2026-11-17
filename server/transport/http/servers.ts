import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type {
  HostKeyFetchView,
  ServerHostKeyConfirmView,
  ServerKeySetView,
  ServerView,
  SshSettingsView,
} from '../../../shared/validation/Server';
import {
  clearServerKey,
  createServer,
  deleteServer,
  findServer,
  listServers,
  updateServer,
} from '../../modules/hostAccess/servers';
import { fetchHostKey } from '../../modules/hostAccess/serverHostKey';
import { confirmAndConnect, setKeyAndConnect } from '../../modules/hostAccess/serverLogin';
import { findSshSettings } from '../../modules/hostAccess/sshSwitch';
import { changeSshSwitch } from '../../modules/sessions/sshAccessDecisions';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /servers and /server-settings (shared/validation/Server.ts has every route and answer): the
 * caller's SSH servers, the one call that sets a server's private key, the fetch and confirm of a
 * server's host key, and the caller's SSH switch.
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

  // seals the key, then logs in once or offers the host key (hostAccess/serverLogin.ts); the login
  // has its own time limit (the connector's), nothing here aborts it earlier
  api.put('/servers/:id/key', async (context: AuthedContext): Promise<ServerKeySetView> =>
    setKeyAndConnect(
      context.state.userId,
      idParam(context),
      context.request.body,
      new AbortController().signal,
    ),
  );

  api.delete('/servers/:id/key', async (context: AuthedContext): Promise<ServerView> =>
    clearServerKey(context.state.userId, idParam(context)),
  );

  // the scan has a time limit of its own (hostAccess/hostKeyScan.ts); nothing here aborts it earlier
  api.post(
    '/servers/:id/host-key/fetch',
    async (context: AuthedContext): Promise<HostKeyFetchView> =>
      fetchHostKey(context.state.userId, idParam(context), new AbortController().signal),
  );

  api.post(
    '/servers/:id/host-key/confirm',
    async (context: AuthedContext): Promise<ServerHostKeyConfirmView> =>
      confirmAndConnect(
        context.state.userId,
        idParam(context),
        context.request.body,
        new AbortController().signal,
      ),
  );

  api.get('/server-settings', async (context: AuthedContext): Promise<SshSettingsView> =>
    findSshSettings(context.state.userId),
  );

  api.patch('/server-settings', async (context: AuthedContext): Promise<SshSettingsView> =>
    changeSshSwitch(context.state.userId, context.request.body),
  );
};
