import type { RouteGroup } from 'yinzerflow';
import { isHubAdmin } from '../../modules/hostAccess/hubAdmin';
import { toolCatalog } from '../../modules/library/toolCatalog';
import type { AuthedContext } from '../hooks/auth';

// /tools: the catalog the agent editor's tool picker shows. The same for every user, except that the
// host access tools are in it only for the hub admin.
export const registerToolRoutes = (api: RouteGroup): void => {
  api.get('/tools', (ctx: AuthedContext) =>
    toolCatalog({ hubAdmin: isHubAdmin(ctx.state.userId) }),
  );
};
