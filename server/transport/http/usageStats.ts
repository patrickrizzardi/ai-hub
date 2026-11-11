import * as v from 'valibot';
import type { RouteGroup } from 'yinzerflow';
import { agentUsageDetail, agentUsageRows } from '../../modules/usageStats/agents';
import { checkTimeZone, resolveRange } from '../../modules/usageStats/range';
import type { Bounds } from '../../modules/usageStats/range';
import { usageSummary } from '../../modules/usageStats/summary';
import { UsageQuerySchema, UsageRowsQuerySchema } from '../../../shared/validation/UsageStats';
import type {
  AgentUsageDetail,
  UsageRows,
  UsageSummary,
} from '../../../shared/validation/UsageStats';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// The lenses served so far; the rest of the contract's lenses answer 400 until they are built.
const ServedLensSchema = v.object({
  lens: v.literal('agents', 'Only the agents lens is served so far'),
});

// The range the query names, for the caller at the time of the request. A bad range or tz is a 400.
const boundsOf = async (
  ctx: AuthedContext,
  query: { range: Bounds['name']; tz: string },
  now: Date,
): Promise<Bounds> => {
  await checkTimeZone(query.tz);
  return resolveRange(ctx.state.userId, query.range, query.tz, now);
};

// /usage: read only, the signed-in user's own usage summed for the Usage page
// (shared/validation/UsageStats.ts, modules/usageStats). Nothing here is pushed; the page reads again.
export const registerUsageStatsRoutes = (api: RouteGroup): void => {
  api.get('/usage/summary', async (ctx: AuthedContext): Promise<UsageSummary> => {
    const now = new Date();
    const query = v.parse(UsageQuerySchema, ctx.request.query);
    return usageSummary(ctx.state.userId, await boundsOf(ctx, query, now), now);
  });

  api.get('/usage/rows', async (ctx: AuthedContext): Promise<UsageRows> => {
    const now = new Date();
    const query = v.parse(UsageRowsQuerySchema, ctx.request.query);
    v.parse(ServedLensSchema, { lens: query.lens });
    return agentUsageRows(ctx.state.userId, await boundsOf(ctx, query, now));
  });

  // Another user's agent, or no such agent, answers 404.
  api.get('/usage/agents/:agentId', async (ctx: AuthedContext): Promise<AgentUsageDetail> => {
    const now = new Date();
    const agentId = idParam(ctx, 'agentId');
    const query = v.parse(UsageQuerySchema, ctx.request.query);
    return agentUsageDetail(ctx.state.userId, agentId, await boundsOf(ctx, query, now));
  });
};
