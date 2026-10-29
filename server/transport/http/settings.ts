import type { RouteGroup } from 'yinzerflow';
import { findHubSettings, updateHubSettings } from '../../modules/settings/hubSettings';
import type { HubSettingsView } from '../../../shared/validation/HubSettings';
import type { AuthedContext } from '../hooks/auth';

/*
 * /settings: the hub's own settings, one set for the whole hub (modules/settings/hubSettings.ts).
 * GET returns every setting with the value in force and where it comes from; PATCH stores the
 * settings it names (null clears one) and returns them all, so the client swaps the answer in
 * without a refetch. No websocket message: nothing else changes them behind a client's back.
 *
 * Any signed-in user may change them; the hub has one owner today (.claude/plans/parked.md, "Any
 * signed-in user may change the hub's settings").
 */
export const registerSettingsRoutes = (api: RouteGroup): void => {
  api.get('/settings', async (_ctx: AuthedContext): Promise<HubSettingsView> => findHubSettings());

  api.patch('/settings', async (ctx: AuthedContext): Promise<HubSettingsView> =>
    updateHubSettings(ctx.request.body),
  );
};
