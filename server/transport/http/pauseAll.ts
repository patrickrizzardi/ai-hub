import type { RouteGroup } from 'yinzerflow';
import { findPauseAll, pauseAll, resumeAll } from '../../modules/sessions/pauseAll';
import type { PauseAllState } from '../../../shared/validation/PauseAll';
import type { AuthedContext } from '../hooks/auth';

/*
 * /pause-all: the owner's pause of every session at once (modules/sessions/pauseAll.ts,
 * shared/validation/PauseAll.ts). GET returns the state; POST /pause-all/pause interrupts every
 * running step of the user's sessions and holds everything from then on; POST /pause-all/resume
 * ends it and hands the held messages over. Each write answers the fresh state, and it is also
 * pushed to the user's clients as a `pauseAll` rowUpdated. Both are idempotent and need no body.
 */
export const registerPauseAllRoutes = (api: RouteGroup): void => {
  api.get('/pause-all', async (ctx: AuthedContext): Promise<PauseAllState> =>
    findPauseAll(ctx.state.userId),
  );

  api.post('/pause-all/pause', async (ctx: AuthedContext): Promise<PauseAllState> =>
    pauseAll(ctx.state.userId),
  );

  api.post('/pause-all/resume', async (ctx: AuthedContext): Promise<PauseAllState> =>
    resumeAll(ctx.state.userId),
  );
};
