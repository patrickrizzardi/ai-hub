import { httpStatusCode } from 'yinzerflow';
import { registerBrowserHostRoutes } from './browserHosts';
import type { RouteGroup } from 'yinzerflow';
import {
  deleteProject,
  findAllProjects,
  findProject,
  findProjectAgents,
  saveProject,
  updateGitApprovals,
  updateVerifyFailLimit,
  updateProject,
} from '../../modules/projects/projects';
import { attachProjectGithub } from '../../modules/projects/attach';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';
import { registerDoorVerdictRoutes } from './doorVerdicts';
import { registerPullListRoutes } from './pullList';
import { registerAutoMergeReadinessRoutes } from './autoMergeReadiness';
import { registerLiveWorkRoutes } from './liveWork';
import { registerProjectPinRoutes } from './projectPins';

/*
 * /projects: the same shape as /rules (see rules.ts for how a handler is built). A POST without a
 * githubUrl creates an empty local workspace; with one it answers at once with the project
 * 'cloning', and the finished row arrives as a "row updated" websocket message. PUT
 * /projects/:id/github { githubUrl } gives a project with no GitHub repository one
 * (projects/attach.ts): the full row back, the same URL again answered as it is, and a refusal (a
 * project already on another repository, histories that do not line up, GitHub not reachable) a
 * 409 saying why. PUT /projects/:id/git-approvals { push?, prCreate?, issueCreate?, merge?,
 * worktreeRemove? } sets which of its agents' gated git actions wait for the owner, each true
 * (waits) or false (runs at once), the ones left out kept; the full row back, and a body naming
 * none, or another key, a 400 (shared/validation/Project.ts GitApprovalsUpdateSchema); merge is
 * 'always', 'gated' or 'never', the others true or false. PUT /projects/:id/verify-fail-limit
 * { limit } sets how many failed verification rounds a card may have before it is no longer sent
 * back to its worker: a whole number of at least 1, or null for no limit; the full row back, a 400
 * for any other value or key. Attaching a
 * project to an agent is not here: it is the agent's
 * projectIds (agents.ts), the same way an agent's rules and runbooks are.
 */
export const registerProjectRoutes = (api: RouteGroup): void => {
  registerLiveWorkRoutes(api);
  registerDoorVerdictRoutes(api);
  registerPullListRoutes(api);
  registerAutoMergeReadinessRoutes(api);
  registerBrowserHostRoutes(api);
  registerProjectPinRoutes(api);

  api.get('/projects', async (ctx: AuthedContext) =>
    (await findAllProjects(ctx.state.userId)).map((project) => project.get({ plain: true })),
  );

  api.get('/projects/:id', async (ctx: AuthedContext) =>
    (await findProject(ctx.state.userId, idParam(ctx))).get({ plain: true }),
  );

  api.get('/projects/:id/agents', async (ctx: AuthedContext) =>
    findProjectAgents(ctx.state.userId, idParam(ctx)),
  );

  api.post('/projects', async (ctx: AuthedContext) => {
    const project = await saveProject(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return project.get({ plain: true });
  });

  api.put('/projects/:id', async (ctx: AuthedContext) =>
    (await updateProject(ctx.state.userId, idParam(ctx), ctx.request.body)).get({ plain: true }),
  );

  api.put('/projects/:id/git-approvals', async (ctx: AuthedContext) =>
    (await updateGitApprovals(ctx.state.userId, idParam(ctx), ctx.request.body)).get({
      plain: true,
    }),
  );

  api.put('/projects/:id/verify-fail-limit', async (ctx: AuthedContext) =>
    (await updateVerifyFailLimit(ctx.state.userId, idParam(ctx), ctx.request.body)).get({
      plain: true,
    }),
  );

  api.put('/projects/:id/github', async (ctx: AuthedContext) =>
    (await attachProjectGithub(ctx.state.userId, idParam(ctx), ctx.request.body)).get({
      plain: true,
    }),
  );

  api.delete('/projects/:id', async (ctx: AuthedContext) => {
    await deleteProject(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
