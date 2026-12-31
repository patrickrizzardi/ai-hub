import type { RouteGroup } from 'yinzerflow';
import type { SessionPulls } from '../../../shared/validation/SessionPulls';
import { sessionPulls } from '../../modules/sessionPulls/sessionPulls';
import { ownedSession } from '../../modules/sessions/sessions';
import type { AuthedContext } from '../hooks/auth';
import { stringParam } from './params';

export const registerSessionPullRoutes = (api: RouteGroup): void => {
  api.get('/sessions/:id/pulls', async (ctx: AuthedContext): Promise<SessionPulls> => {
    const { userId } = ctx.state;
    const session = await ownedSession(userId, stringParam(ctx));
    return sessionPulls(userId, session.id);
  });
};
