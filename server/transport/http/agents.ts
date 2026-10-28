import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  deleteAgent,
  findAgent,
  findAllAgents,
  saveAgent,
  updateAgent,
} from '../../modules/library/agents';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// /agents: the same shape as /rules (see rules.ts for how a handler is built).
export const registerAgentRoutes = (api: RouteGroup): void => {
  api.get('/agents', async (ctx: AuthedContext) =>
    (await findAllAgents(ctx.state.userId)).map((agent) => agent.get({ plain: true })),
  );

  api.get('/agents/:id', async (ctx: AuthedContext) =>
    (await findAgent(ctx.state.userId, idParam(ctx))).get({ plain: true }),
  );

  api.post('/agents', async (ctx: AuthedContext) => {
    const agent = await saveAgent(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return agent.get({ plain: true });
  });

  api.put('/agents/:id', async (ctx: AuthedContext) =>
    (await updateAgent(ctx.state.userId, idParam(ctx), ctx.request.body)).get({ plain: true }),
  );

  api.delete('/agents/:id', async (ctx: AuthedContext) => {
    await deleteAgent(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
