import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import { buildContextBreakdown } from '../../modules/claude/context/contextBreakdown';
import {
  deleteAgent,
  findAgent,
  findAllAgents,
  saveAgent,
  updateAgent,
} from '../../modules/library/agents';
import type { AgentDetail } from '../../../shared/validation/Agent';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// /agents: the same shape as /rules (see rules.ts for how a handler is built). An agent travels
// with the ids of its rules and runbooks, so one PUT replaces the agent and its links together.
export const registerAgentRoutes = (api: RouteGroup): void => {
  api.get('/agents', async (ctx: AuthedContext) => findAllAgents(ctx.state.userId));

  // The one read that carries the context breakdown: computed from stored counts on each request,
  // so it is left out of the list and of what a save returns.
  api.get('/agents/:id', async (ctx: AuthedContext): Promise<AgentDetail> => {
    const agent = await findAgent(ctx.state.userId, idParam(ctx));
    // roles and the library sections have no backing tables yet: the backend work fills them in
    const empty = {
      groups: [],
      attachedCount: 0,
      totals: { upFront: 0, onDemand: 0, complete: true },
    };
    return {
      ...agent,
      roles: [],
      rules: empty,
      runbooks: empty,
      contextBreakdown: await buildContextBreakdown(agent),
    };
  });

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
