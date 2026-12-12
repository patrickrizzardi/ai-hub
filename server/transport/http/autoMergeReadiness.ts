import type { RouteGroup } from 'yinzerflow';
import type { AutoMergeReadiness } from '../../../shared/validation/AutoMergeReadiness';
import { projectReadiness } from '../../modules/autoMergeReadiness/projectReadiness';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

export const registerAutoMergeReadinessRoutes = (api: RouteGroup): void => {
  api.get(
    '/projects/:id/auto-merge-readiness',
    async (ctx: AuthedContext): Promise<AutoMergeReadiness> =>
      projectReadiness(ctx.state.userId, idParam(ctx)),
  );
};
