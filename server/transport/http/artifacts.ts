import type { RouteGroup } from 'yinzerflow';
import { httpStatusCode } from 'yinzerflow';
import { getArtifact, listArtifacts, patchFrame } from '../../modules/artifacts/artifacts';
import { unwrapArtifact } from '../../modules/artifacts/errors';
import { createMark, deleteMark } from '../../modules/artifacts/marks';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /artifacts: a thin layer for the owner's Artifacts page and viewer (shared/validation/
 * Artifact.ts). Each handler reads what the request carries, calls one module function and returns
 * the row; the module validates input and answers every refusal as a value, which `unwrapArtifact`
 * throws for onError to turn into a response (transport/errors.ts). The user id goes into every
 * module call, so an artifact that belongs to someone else is a 404. Artifacts are made and
 * updated by agents' tools, never here; their pushes reach the owner as 'rowUpdated' messages. A
 * mark returns its full row, which the client swaps in with no refetch. The owner's frame drag or
 * resize (PATCH) answers the full detail and makes no version.
 */

export const registerArtifactRoutes = (api: RouteGroup): void => {
  // ?projectId=<id>|none; no projectId lists every artifact that is not archived. Rows carry no
  // content.
  api.get('/artifacts', async (ctx: AuthedContext) =>
    unwrapArtifact(await listArtifacts(ctx.state.userId, ctx.request.query)),
  );

  // ?version=N, the latest when left out; an archived artifact is readable
  api.get('/artifacts/:id', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await getArtifact(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.query),
    ),
  );

  // {x?, y?, width?}, at least one; answers the latest detail
  api.patch('/artifacts/:id/frames/:frameId', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await patchFrame(
        ctx.state.userId,
        ctx.request.params?.['id'] ?? '',
        ctx.request.params?.['frameId'] ?? '',
        ctx.request.body,
      ),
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
