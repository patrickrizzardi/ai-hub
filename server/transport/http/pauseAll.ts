import * as v from 'valibot';
import type { RouteGroup } from 'yinzerflow';
import {
  findPauseAll,
  killAll,
  pauseAll,
  resumeAll,
  stopAll,
} from '../../modules/sessions/pauseAll';
import { ControlRequestSchema } from '../../../shared/validation/AgentControls';
import type { PauseAllState } from '../../../shared/validation/PauseAll';
import type { AuthedContext } from '../hooks/auth';

/*
 * /pause-all: the owner's Pause, Stop, Kill and Resume of every session at once
 * (modules/sessions/pauseAll.ts, shared/validation/PauseAll.ts, shared/validation/AgentControls.ts for
 * what each verb does). GET returns the state; POST /pause-all/pause holds every session and lets each
 * running tool call finish; POST /pause-all/stop interrupts every running step and holds everything;
 * POST /pause-all/kill cancels every run and drops what was held; POST /pause-all/resume ends the
 * owner's holds and hands the held messages over. Stop and kill take an optional ControlRequest body
 * (`letFinish`). Each write answers the fresh state, and it is also pushed to the user's clients as a
 * `pauseAll` rowUpdated. All are idempotent.
 */
const letFinishOf = (body: unknown): Set<string> =>
  new Set(v.parse(ControlRequestSchema, body ?? {}).letFinish ?? []);

export const registerPauseAllRoutes = (api: RouteGroup): void => {
  api.get('/pause-all', async (ctx: AuthedContext): Promise<PauseAllState> =>
    findPauseAll(ctx.state.userId),
  );

  api.post('/pause-all/pause', async (ctx: AuthedContext): Promise<PauseAllState> =>
    pauseAll(ctx.state.userId),
  );

  api.post('/pause-all/stop', async (ctx: AuthedContext): Promise<PauseAllState> =>
    stopAll(ctx.state.userId, letFinishOf(ctx.request.body)),
  );

  api.post('/pause-all/kill', async (ctx: AuthedContext): Promise<PauseAllState> =>
    killAll(ctx.state.userId, letFinishOf(ctx.request.body)),
  );

  api.post('/pause-all/resume', async (ctx: AuthedContext): Promise<PauseAllState> =>
    resumeAll(ctx.state.userId),
  );
};
