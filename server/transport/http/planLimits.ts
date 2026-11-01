import type { RouteGroup } from 'yinzerflow';
import { findPlanLimits } from '../../modules/claude/planLimits';
import type { PlanLimitsAnswer } from '../../../shared/validation/PlanLimits';
import type { AuthedContext } from '../hooks/auth';

// /plan-limits: read only, `{ limits }`, the signed-in user's plan usage windows as the CLI last
// reported them (modules/claude/planLimits.ts), null before any run has. Later changes arrive as a
// `planLimits` rowUpdated on the user's socket.
export const registerPlanLimitRoutes = (api: RouteGroup): void => {
  api.get('/plan-limits', async (ctx: AuthedContext): Promise<PlanLimitsAnswer> => ({
    limits: await findPlanLimits(ctx.state.userId),
  }));
};
