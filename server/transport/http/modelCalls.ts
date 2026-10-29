import type { RouteGroup } from 'yinzerflow';
import { summarizeModelCalls } from '../../modules/modelCalls/modelCalls';
import type { ModelCallSummary } from '../../../shared/validation/ModelCall';
import type { AuthedContext } from '../hooks/auth';

// /model-calls: read only, the signed-in user's own calls. Rows are written by the hub as it makes
// each call (modules/modelCalls/modelCalls.ts); this sums them for a dashboard.
export const registerModelCallRoutes = (api: RouteGroup): void => {
  api.get('/model-calls/summary', async (ctx: AuthedContext): Promise<ModelCallSummary> =>
    summarizeModelCalls(ctx.state.userId, ctx.request.query),
  );
};
