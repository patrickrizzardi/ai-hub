import * as v from 'valibot';
import type { RouteGroup } from 'yinzerflow';
import { ControlsScopeSchema } from '../../../shared/validation/AgentControls';
import type { ControlResult, ControlsPreview } from '../../../shared/validation/AgentControls';
import { controlAgent } from '../../modules/sessions/controls';
import { controlsPreview } from '../../modules/sessions/controlsPreview';
import { ownedSession } from '../../modules/sessions/sessions';
import type { AuthedContext } from '../hooks/auth';

/*
 * /agent-controls: the owner's Pause, Stop, Kill and Resume of one agent and every agent below it
 * (modules/sessions/controls.ts, shared/validation/AgentControls.ts has the shapes and what each verb
 * does). POST /agent-controls/:sessionId/<pause|stop|kill|resume> answers the ControlResult; pause and
 * resume take no body, stop and kill take an optional ControlRequest. GET /agent-controls/preview
 * answers the live dialog's data for ?sessionId=<uuid> and the agents below it, or for every session
 * of the user without it. A session that is not the user's is a 404; a bad body or query is a 400.
 */
const SessionIdQuerySchema = v.optional(v.pipe(v.string(), v.uuid()));

export const registerAgentControlRoutes = (api: RouteGroup): void => {
  // before the :sessionId routes: the path has a different shape, but keep it first for reading
  api.get('/agent-controls/preview', async (ctx: AuthedContext): Promise<ControlsPreview> => {
    const { userId } = ctx.state;
    const sessionId = v.parse(SessionIdQuerySchema, ctx.request.query?.['sessionId']);
    if (sessionId === undefined) return controlsPreview(userId, { kind: 'all' });
    const scope = v.parse(ControlsScopeSchema, { kind: 'agent', sessionId });
    await ownedSession(userId, sessionId);
    return controlsPreview(userId, scope);
  });

  for (const verb of ['pause', 'stop', 'kill', 'resume'] as const) {
    api.post(
      `/agent-controls/:sessionId/${verb}`,
      async (ctx: AuthedContext): Promise<ControlResult> =>
        controlAgent(
          ctx.state.userId,
          ctx.request.params?.['sessionId'] ?? '',
          verb,
          ctx.request.body,
        ),
    );
  }
};
