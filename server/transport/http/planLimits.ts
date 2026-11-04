import type { RouteGroup } from 'yinzerflow';
import { findAccountPlanLimits, findPlanLimits } from '../../modules/claude/planLimits';
import type { PlanLimitsAnswer } from '../../../shared/validation/PlanLimits';
import type { AuthedContext } from '../hooks/auth';

// /plan-limits: read only, `{ limits, accounts }` (shared/validation/PlanLimits.ts): the newest plan
// usage windows the CLI reported for any of the user's accounts (null before any run has), and each
// account with its own (modules/claude/planLimits.ts). Later changes arrive as a `planLimits`
// rowUpdated on the user's socket, naming the account.
export const registerPlanLimitRoutes = (api: RouteGroup): void => {
  api.get('/plan-limits', async (ctx: AuthedContext): Promise<PlanLimitsAnswer> => {
    const [limits, accounts] = await Promise.all([
      findPlanLimits(ctx.state.userId),
      findAccountPlanLimits(ctx.state.userId),
    ]);
    return { limits, accounts };
  });
};
