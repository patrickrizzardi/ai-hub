import * as v from 'valibot';
import type { RouteGroup } from 'yinzerflow';
import { readHistory } from '../../modules/resourceUsage/history';
import { liveUsageFor } from '../../modules/resourceUsage/liveView';
import { latestSample } from '../../modules/resourceUsage/sampler';
import { ResourceHistoryQuerySchema } from '../../../shared/validation/ResourceUsage';
import type { ResourceHistory, ResourceUsageLive } from '../../../shared/validation/ResourceUsage';
import type { AuthedContext } from '../hooks/auth';

// /resource-usage: read only, the signed-in user's own sessions and services (shared/validation/
// ResourceUsage.ts, modules/resourceUsage). The live answer is also pushed to the connections that
// sent resourceWatch, after each sampler cycle (resourcePush.ts). A bad history query is a 400; another user's project is a 404.
export const registerResourceUsageRoutes = (api: RouteGroup): void => {
  api.get('/resource-usage', async (ctx: AuthedContext): Promise<ResourceUsageLive> =>
    liveUsageFor(ctx.state.userId, latestSample()),
  );

  api.get('/resource-usage/history', async (ctx: AuthedContext): Promise<ResourceHistory> => {
    const query = v.parse(ResourceHistoryQuerySchema, ctx.request.query);
    return readHistory(ctx.state.userId, query);
  });
};
