import * as v from 'valibot';
import type { RouteGroup } from 'yinzerflow';
import { agentUsageDetail, agentUsageRows } from '../../modules/usageStats/agents';
import { chatUsageDetail, chatUsageRows } from '../../modules/usageStats/chats';
import { planUsageDetail, planUsageRows } from '../../modules/usageStats/plans';
import { checkTimeZone, resolveRange } from '../../modules/usageStats/range';
import type { Bounds } from '../../modules/usageStats/range';
import { usageSummary } from '../../modules/usageStats/summary';
import { taskUsageDetail, taskUsageRows } from '../../modules/usageStats/tasks';
import { UsageQuerySchema, UsageRowsQuerySchema } from '../../../shared/validation/UsageStats';
import type {
  AgentUsageDetail,
  ChatUsageDetail,
  PlanUsageDetail,
  TaskUsageDetail,
  UsageLens,
  UsageRows,
  UsageSummary,
} from '../../../shared/validation/UsageStats';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// The range the query names, for the caller at the time of the request. A bad range or tz is a 400.
const boundsOf = async (
  ctx: AuthedContext,
  query: { range: Bounds['name']; tz: string },
  now: Date,
): Promise<Bounds> => {
  await checkTimeZone(query.tz);
  return resolveRange(ctx.state.userId, query.range, query.tz, now);
};

const lenses: Record<UsageLens, (userId: number, bounds: Bounds) => Promise<UsageRows>> = {
  agents: agentUsageRows,
  chats: chatUsageRows,
  tasks: taskUsageRows,
  plans: planUsageRows,
};

// The bounds of a detail's ?range=&tz=, for the caller now.
const detailBounds = async (ctx: AuthedContext): Promise<Bounds> =>
  boundsOf(ctx, v.parse(UsageQuerySchema, ctx.request.query), new Date());

// /usage: read only, the signed-in user's own usage summed for the Usage page
// (shared/validation/UsageStats.ts, modules/usageStats). Nothing here is pushed; the page reads again.
// Each detail answers 404 for another user's item, or for none.
export const registerUsageStatsRoutes = (api: RouteGroup): void => {
  api.get('/usage/summary', async (ctx: AuthedContext): Promise<UsageSummary> => {
    const now = new Date();
    const query = v.parse(UsageQuerySchema, ctx.request.query);
    return usageSummary(ctx.state.userId, await boundsOf(ctx, query, now), now);
  });

  api.get('/usage/rows', async (ctx: AuthedContext): Promise<UsageRows> => {
    const now = new Date();
    const query = v.parse(UsageRowsQuerySchema, ctx.request.query);
    return lenses[query.lens](ctx.state.userId, await boundsOf(ctx, query, now));
  });

  api.get('/usage/agents/:agentId', async (ctx: AuthedContext): Promise<AgentUsageDetail> => {
    const agentId = idParam(ctx, 'agentId');
    return agentUsageDetail(ctx.state.userId, agentId, await detailBounds(ctx));
  });

  api.get('/usage/chats/:sessionId', async (ctx: AuthedContext): Promise<ChatUsageDetail> => {
    const sessionId = ctx.request.params?.['sessionId'] ?? '';
    return chatUsageDetail(ctx.state.userId, sessionId, await detailBounds(ctx));
  });

  api.get('/usage/tasks/:taskId', async (ctx: AuthedContext): Promise<TaskUsageDetail> => {
    const taskId = idParam(ctx, 'taskId');
    return taskUsageDetail(ctx.state.userId, taskId, await detailBounds(ctx));
  });

  api.get('/usage/plans/:planId', async (ctx: AuthedContext): Promise<PlanUsageDetail> => {
    const planId = idParam(ctx, 'planId');
    return planUsageDetail(ctx.state.userId, planId, await detailBounds(ctx));
  });
};
