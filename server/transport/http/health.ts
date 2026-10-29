import { httpStatusCode } from 'yinzerflow';
import type { Context, RouteGroup } from 'yinzerflow';
import { checkHealth } from '../../modules/health/health';
import { log } from '../log';

// /health: the one route that answers without a signed-in user (publicRoutes in hooks/index.ts),
// for the compose healthcheck and anything that waits on the hub. The body says only whether the
// hub is up and its database answers: no version, no configuration, no reason for a failure (the
// reason goes to the log).
export const registerHealthRoutes = (api: RouteGroup): void => {
  api.get('/health', async (ctx: Context): Promise<{ ok: boolean }> => {
    const health = await checkHealth();
    if (health.ok) return { ok: true };
    log.warn('The health check failed', health.error);
    ctx.response.setStatusCode(httpStatusCode.serviceUnavailable);
    return { ok: false };
  });
};
