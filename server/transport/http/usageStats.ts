import * as v from 'valibot';
import type { RouteGroup } from 'yinzerflow';
import { usageAccountId, usageAccounts } from '../../modules/usageStats/accounts';
import { agentUsageDetail, agentUsageRows } from '../../modules/usageStats/agents';
import { chatUsageDetail, chatUsageRows } from '../../modules/usageStats/chats';
import { usageEfficiency } from '../../modules/usageStats/efficiency';
import { planUsageDetail, planUsageRows } from '../../modules/usageStats/plans';
import { usagePicker } from '../../modules/usageStats/picker';
import { resolvePickerRange } from '../../modules/usageStats/pickerRange';
import { usageQuality } from '../../modules/usageStats/quality';
import { checkTimeZone, resolveRange } from '../../modules/usageStats/range';
import type { Bounds } from '../../modules/usageStats/range';
import { usageReliability } from '../../modules/usageStats/reliability';
import { usageSummary } from '../../modules/usageStats/summary';
import { taskUsageDetail, taskUsageRows } from '../../modules/usageStats/tasks';
import { usageTools } from '../../modules/usageStats/tools';
import { usageTrends } from '../../modules/usageStats/trends';
import { usageWaiting } from '../../modules/usageStats/waiting';
import {
  UsageEfficiencyQuerySchema,
  UsageReliabilityQuerySchema,
  UsageTrendsQuerySchema,
} from '../../../shared/validation/UsageTabs';
import type {
  UsageEfficiency,
  UsageReliability,
  UsageTrends,
} from '../../../shared/validation/UsageTabs';
import {
  UsageQualityQuerySchema,
  UsageWaitingQuerySchema,
} from '../../../shared/validation/UsageCards';
import type { UsageQuality, UsageWaiting } from '../../../shared/validation/UsageCards';
import { UsagePickerQuerySchema } from '../../../shared/validation/UsagePicker';
import { UsageToolsQuerySchema } from '../../../shared/validation/UsageTools';
import type { UsageTools } from '../../../shared/validation/UsageTools';
import type { UsagePicker } from '../../../shared/validation/UsagePicker';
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
import { idParam, stringParam } from './params';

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
// (shared/validation/UsageStats.ts, UsageTabs.ts, UsageCards.ts, UsagePicker.ts and UsageTools.ts,
// modules/usageStats). Nothing here is pushed; the page reads again.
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

  api.get('/usage/tabs/efficiency', async (ctx: AuthedContext): Promise<UsageEfficiency> => {
    const query = v.parse(UsageEfficiencyQuerySchema, ctx.request.query);
    return usageEfficiency(ctx.state.userId, await boundsOf(ctx, query, new Date()), query.view);
  });

  api.get('/usage/tabs/reliability', async (ctx: AuthedContext): Promise<UsageReliability> => {
    const query = v.parse(UsageReliabilityQuerySchema, ctx.request.query);
    return usageReliability(ctx.state.userId, await boundsOf(ctx, query, new Date()));
  });

  api.get('/usage/tabs/trends', async (ctx: AuthedContext): Promise<UsageTrends> => {
    const query = v.parse(UsageTrendsQuerySchema, ctx.request.query);
    const bounds = await boundsOf(ctx, query, new Date());
    return usageTrends(ctx.state.userId, bounds, query.metric, query.split);
  });

  api.get('/usage/tabs/quality', async (ctx: AuthedContext): Promise<UsageQuality> => {
    const now = new Date();
    const query = v.parse(UsageQualityQuerySchema, ctx.request.query);
    return usageQuality(ctx.state.userId, await boundsOf(ctx, query, now), now);
  });

  api.get('/usage/tabs/waiting', async (ctx: AuthedContext): Promise<UsageWaiting> => {
    const now = new Date();
    const query = v.parse(UsageWaitingQuerySchema, ctx.request.query);
    return usageWaiting(ctx.state.userId, await boundsOf(ctx, query, now), now);
  });

  api.get('/usage/tabs/tools', async (ctx: AuthedContext): Promise<UsageTools> => {
    const query = v.parse(UsageToolsQuerySchema, ctx.request.query);
    return usageTools(ctx.state.userId, await boundsOf(ctx, query, new Date()));
  });

  // The user's own picker calls and rule injections, which belong to no account: no accountId.
  api.get('/usage/tabs/rules', async (ctx: AuthedContext): Promise<UsagePicker> => {
    const query = v.parse(UsagePickerQuerySchema, ctx.request.query);
    await checkTimeZone(query.tz);
    const bounds = await resolvePickerRange(
      { userId: ctx.state.userId, purpose: query.purpose },
      query.range,
      query.tz,
      new Date(),
    );
    return usagePicker(ctx.state.userId, query.purpose, bounds);
  });

  api.get('/usage/agents/:agentId', async (ctx: AuthedContext): Promise<AgentUsageDetail> => {
    const agentId = idParam(ctx, 'agentId');
    return agentUsageDetail(ctx.state.userId, agentId, await detailBounds(ctx));
  });

  api.get('/usage/chats/:sessionId', async (ctx: AuthedContext): Promise<ChatUsageDetail> => {
    const sessionId = stringParam(ctx, 'sessionId');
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
