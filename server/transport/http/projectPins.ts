import type { RouteGroup } from 'yinzerflow';
import { replacePinnedProjects } from '../../modules/projects/pins';
import type { AuthedContext } from '../hooks/auth';

export const registerProjectPinRoutes = (api: RouteGroup): void => {
  api.put('/projects/pins', async (ctx: AuthedContext) =>
    (await replacePinnedProjects(ctx.state.userId, ctx.request.body)).map((project) =>
      project.get({ plain: true }),
    ),
  );
};
