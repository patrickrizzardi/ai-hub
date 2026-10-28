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

// /agents: the same shape as /rules (see rules.ts for how a handler is built). An agent travels
// with the ids of its rules and runbooks, so one PUT replaces the agent and its links together.
export const registerAgentRoutes = (api: RouteGroup): void => {
  api.get('/agents', async (ctx: AuthedContext) => findAllAgents(ctx.state.userId));

  api.get('/agents/:id', async (ctx: AuthedContext) =>
    findAgent(ctx.state.userId, idParam(ctx)),
  );

  api.post('/agents', async (ctx: AuthedContext) => {
    const agent = await saveAgent(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return agent;
  });

  api.put('/agents/:id', async (ctx: AuthedContext) =>
    updateAgent(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/agents/:id', async (ctx: AuthedContext) => {
    await deleteAgent(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
