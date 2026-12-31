import type { RouteGroup } from 'yinzerflow';
import type { WalkthroughList, WalkthroughView } from '../../../shared/validation/Walkthrough';
import {
  listSessionWalkthroughs,
  pressWalkthrough,
  retryPress,
} from '../../modules/sessions/walkthroughs/service';
import type { AuthedContext } from '../hooks/auth';
import { stringParam } from './params';

export const registerWalkthroughRoutes = (api: RouteGroup): void => {
  api.get('/sessions/:id/walkthroughs', async (ctx: AuthedContext): Promise<WalkthroughList> => ({
    walkthroughs: await listSessionWalkthroughs(ctx.state.userId, stringParam(ctx)),
  }));

  api.post('/walkthroughs/:id/press', async (ctx: AuthedContext): Promise<WalkthroughView> =>
    pressWalkthrough(ctx.state.userId, stringParam(ctx), ctx.request.body),
  );

  api.post('/walkthrough-presses/:id/retry', async (ctx: AuthedContext): Promise<WalkthroughView> =>
    retryPress(ctx.state.userId, stringParam(ctx)),
  );
};
