import * as v from 'valibot';
import type { RouteGroup } from 'yinzerflow';
import { usageAccountId, usageAccounts } from '../../modules/usageStats/accounts';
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
  UsageAccounts,
  UsageLens,
  UsageRows,
  UsageSummary,
} from '../../../shared/validation/UsageStats';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// The range the query names, on the account it names (the caller's default when it names none),
// for the caller at the time of the request. A bad range, tz or accountId is a 400; an account that
// is not the caller's is a 404.
const boundsOf = async (
  ctx: AuthedContext,
  query: { range: Bounds['name']; tz: string; accountId?: number | undefined },
  now: Date,
): Promise<Bounds> => {
  await checkTimeZone(query.tz);
  const accountId = await usageAccountId(ctx.state.userId, query.accountId);
  return resolveRange(accountId, query.range, query.tz, now);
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
// Each detail answers 404 for another user's item, or for none, and every read but the accounts
// list answers 404 for another user's account.
export const registerUsageStatsRoutes = (api: RouteGroup): void => {
  api.get('/usage/accounts', async (ctx: AuthedContext): Promise<UsageAccounts> =>
    usageAccounts(ctx.state.userId, new Date()),
  );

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
