import type { RouteGroup } from 'yinzerflow';
import { httpStatusCode } from 'yinzerflow';
import { getArtifact, listArtifacts, listArtifactsMadeBy } from '../../modules/artifacts/artifacts';
import { unwrapArtifact } from '../../modules/artifacts/errors';
import { createMark, deleteMark } from '../../modules/artifacts/marks';
import { ownedSession, sessionsInTreeAndHandOffChain } from '../../modules/sessions/sessions';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /artifacts: a thin layer for the owner's Artifacts page and viewer (shared/validation/
 * Artifact.ts). Each handler reads what the request carries, calls one module function and returns
 * the row; the module validates input and answers every refusal as a value, which `unwrapArtifact`
 * throws for onError to turn into a response (transport/errors.ts). The user id goes into every
 * module call, so an artifact that belongs to someone else is a 404. Artifacts are made and
 * updated by agents' tools, never here; their pushes reach the owner as 'rowUpdated' messages. A
 * mark returns its full row, which the client swaps in with no refetch.
 */

export const registerArtifactRoutes = (api: RouteGroup): void => {
  // ?projectId=<id>|none narrows to one project (none: artifacts of no project); no projectId lists every artifact that is not archived. Rows carry no
  // content.
  api.get('/artifacts', async (ctx: AuthedContext) =>
    unwrapArtifact(await listArtifacts(ctx.state.userId, ctx.request.query)),
  );

  // The artifacts made by the session and by every session in its tree and hand-off chain, in the
  // shape and order of GET /artifacts. A session that is not the caller's is a 404.
  api.get('/sessions/:id/artifacts', async (ctx: AuthedContext) => {
    const { userId } = ctx.state;
    const session = await ownedSession(userId, ctx.request.params?.['id'] ?? '');
    return unwrapArtifact(
      await listArtifactsMadeBy(userId, await sessionsInTreeAndHandOffChain(userId, session.id)),
    );
  });

  // ?version=N, the latest when left out; an archived artifact is readable
  api.get('/artifacts/:id', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await getArtifact(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
    ),
  );

  api.post('/artifacts/:id/marks', async (ctx: AuthedContext) => {
    const mark = unwrapArtifact(
      await createMark(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
    );
    ctx.response.setStatusCode(httpStatusCode.created);
    return mark;
  });

  api.delete('/artifacts/:id/marks/:markId', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await deleteMark(ctx.state.userId, ctx.request.params?.['id'] ?? '', idParam(ctx, 'markId')),
    ),
  );
};
