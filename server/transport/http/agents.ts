import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  buildContextBreakdown,
  buildPromptText,
} from '../../modules/claude/context/contextBreakdown';
import { pushAgents, statusOf, withStatus } from '../../modules/library/agentStatus';
import { bulkPreview, bulkSave } from '../../modules/library/bulkAgents';
import { unwrapNote } from '../../modules/notes/errors';
import { grantedHubTools } from '../../modules/org/reach';
import {
  deleteAgent,
  findAgent,
  findAgentLibrary,
  findAllAgents,
  saveAgent,
  updateAgentWithGrants,
} from '../../modules/library/agents';
import type { AgentDetail } from '../../../shared/validation/Agent';
import type { PromptText } from '../../../shared/validation/PromptText';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

// /agents: the same shape as /rules (see rules.ts for how a handler is built). An agent travels
// with the ids of its rules and runbooks, so one PUT replaces the agent and its links together.
export const registerAgentRoutes = (api: RouteGroup): void => {
  // Every agent row leaves through withStatus: its live flag and prompt total (AgentStatusSchema).
  api.get('/agents', async (ctx: AuthedContext) =>
    withStatus(ctx.state.userId, await findAllAgents(ctx.state.userId)),
  );

  // Bulk edit (BulkAgent.ts): the review writes nothing, the save is all or nothing. Registered
  // before /agents/:id so "bulk" is never read as an id.
  api.post('/agents/bulk/preview', async (ctx: AuthedContext) =>
    bulkPreview(ctx.state.userId, ctx.request.body),
  );

  api.put('/agents/bulk', async (ctx: AuthedContext) => {
    const { agents } = await bulkSave(ctx.state.userId, ctx.request.body);
    return { agents: await withStatus(ctx.state.userId, agents) };
  });

  // The one read that carries the context breakdown and the hub tools the agent is granted:
  // computed on each request, so they are left out of the list and of what a save returns.
  api.get('/agents/:id', async (ctx: AuthedContext): Promise<AgentDetail> => {
    const agent = await findAgent(ctx.state.userId, idParam(ctx));
    const granted = await grantedHubTools(agent.userId, agent.id, null);
    // the agent's own prompt, in no session: no project's items
    const contextBreakdown = unwrapNote(
      await buildContextBreakdown(agent, granted, { projectId: null }),
    );
    return {
      ...agent,
      // the list's figure is this breakdown's total, so the two cannot differ
      ...statusOf(agent.id, {
        tokens: contextBreakdown.upFrontTokens,
        complete: contextBreakdown.complete,
      }),
      ...(await findAgentLibrary(agent)),
      contextBreakdown,
      grantedHubTools: granted,
    };
  });

  // The text behind that breakdown's items (PromptText.ts), in the breakdown's order: read on
  // demand because it is large, so the agent's GET and its "row updated" rows stay lean. It is the
  // agent's own, scoped like the GET: another user's agent answers 404.
  api.get('/agents/:id/prompt', async (ctx: AuthedContext): Promise<PromptText> => {
    const agent = await findAgent(ctx.state.userId, idParam(ctx));
    return unwrapNote(
      await buildPromptText(agent, await grantedHubTools(agent.userId, agent.id, null)),
    );
  });

  api.post('/agents', async (ctx: AuthedContext) => {
    const agent = await saveAgent(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return (await withStatus(ctx.state.userId, [agent]))[0];
  });

  // The body may carry boardGrants (AgentUpdateSchema): this agent's board edit access, saved in the
  // same transaction, and boardAdmin, the owner's board admin switch for it. When either changed, the agent's row is pushed too, so every client showing the
  // agent hears of it; a push that fails is logged, since the client reloads on load and reconnect.
  api.put('/agents/:id', async (ctx: AuthedContext) => {
    const { userId } = ctx.state;
    const { agent, boardChanged } = await updateAgentWithGrants(
      userId,
      idParam(ctx),
      ctx.request.body,
    );
    if (boardChanged) {
      pushAgents(userId, [agent.id]).catch((error: unknown) => {
        console.error(`Pushing agent ${agent.id} after its board settings changed failed`, error);
      });
    }
    return (await withStatus(userId, [agent]))[0];
  });

  api.delete('/agents/:id', async (ctx: AuthedContext) => {
    await deleteAgent(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
