import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  createAllowedHost,
  deleteAllowedHost,
  listAllowedHosts,
  updateAllowedHost,
} from '../../modules/browserDriver/allowedHosts';
import type { BrowserAllowedHostView } from '../../../shared/validation/BrowserAllowedHost';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

export const registerBrowserHostRoutes = (api: RouteGroup): void => {
  api.get(
    '/projects/:id/browser-hosts',
    async (ctx: AuthedContext): Promise<Array<BrowserAllowedHostView>> =>
      listAllowedHosts(ctx.state.userId, idParam(ctx)),
  );

  api.post(
    '/projects/:id/browser-hosts',
    async (ctx: AuthedContext): Promise<BrowserAllowedHostView> => {
      const created = await createAllowedHost(ctx.state.userId, idParam(ctx), ctx.request.body);
      ctx.response.setStatusCode(httpStatusCode.created);
      return created;
    },
  );

  api.put(
    '/projects/:id/browser-hosts/:hostId',
    async (ctx: AuthedContext): Promise<BrowserAllowedHostView> =>
      updateAllowedHost(ctx.state.userId, idParam(ctx), idParam(ctx, 'hostId'), ctx.request.body),
  );

  api.delete('/projects/:id/browser-hosts/:hostId', async (ctx: AuthedContext): Promise<void> => {
    await deleteAllowedHost(ctx.state.userId, idParam(ctx), idParam(ctx, 'hostId'));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
