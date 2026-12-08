import type { RouteGroup } from 'yinzerflow';
import type { LiveWorkSnapshot } from '../../../shared/validation/LiveWork';
import { liveSnapshot } from '../../modules/liveWork/liveWork';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * GET /projects/:id/live (shared/validation/LiveWork.ts has the answer): the project's live work
 * data, the signed-in user's own project only (another user's answers 404 like one that does not
 * exist). Its live feed is the websocket's liveWatch (ws/liveWatch.ts).
 */
export const registerLiveWorkRoutes = (api: RouteGroup): void => {
  api.get('/projects/:id/live', async (ctx: AuthedContext): Promise<LiveWorkSnapshot> =>
    liveSnapshot(ctx.state.userId, idParam(ctx)),
  );
};
