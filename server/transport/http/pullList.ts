import type { RouteGroup } from 'yinzerflow';
import type { ProjectPulls } from '../../../shared/validation/PullList';
import { projectPulls } from '../../modules/pullList/pullList';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

export const registerPullListRoutes = (api: RouteGroup): void => {
  api.get('/projects/:id/pulls', async (ctx: AuthedContext): Promise<ProjectPulls> =>
    projectPulls(ctx.state.userId, idParam(ctx)),
  );
};
