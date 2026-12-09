import type { RouteGroup } from 'yinzerflow';
import type { DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import { computeDoorVerdict, storedDoorVerdicts } from '../../modules/doorVerdict/doorVerdict';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * The dry-run door verdict of a pull request (shared/validation/DoorVerdict.ts has the answers):
 * the signed-in user's own project only. Nothing here merges.
 */
export const registerDoorVerdictRoutes = (api: RouteGroup): void => {
  api.get(
    '/projects/:id/pulls/:prNumber/door-verdict',
    async (ctx: AuthedContext): Promise<DoorVerdictView> =>
      computeDoorVerdict(ctx.state.userId, idParam(ctx), idParam(ctx, 'prNumber')),
  );
  api.get(
    '/projects/:id/pulls/:prNumber/door-verdicts',
    async (ctx: AuthedContext): Promise<Array<DoorVerdictView>> =>
      storedDoorVerdicts(ctx.state.userId, idParam(ctx), idParam(ctx, 'prNumber')),
  );
};
