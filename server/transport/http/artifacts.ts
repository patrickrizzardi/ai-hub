import type { RouteGroup } from 'yinzerflow';
import { httpStatusCode } from 'yinzerflow';
import { getArtifact } from '../../modules/artifacts/artifacts';
import { listArtifacts, listArtifactsMadeBy } from '../../modules/artifacts/lists';
import { unwrapArtifact } from '../../modules/artifacts/errors';
import { editMark, deleteMark, undeleteMark } from '../../modules/artifacts/markEdits';
import { createMark } from '../../modules/artifacts/marks';
import { takeInOutsideMarks } from '../../modules/artifacts/share/intake';
import {
  createShare,
  listShares,
  republishShare,
  revokeShare,
  updateShare,
} from '../../modules/artifacts/share/shares';
import { ownedSession } from '../../modules/sessions/sessions';
import { sessionsInTreeAndHandOffChain } from '../../modules/sessions/handOffChain';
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
  api.get('/artifacts/:id', async (ctx: AuthedContext) => {
    const artifactId = ctx.request.params?.['id'] ?? '';
    await takeInOutsideMarks({ artifactId, userId: ctx.state.userId });
    return unwrapArtifact(await getArtifact(ctx.state.userId, artifactId, ctx.request.query));
  });

  api.post('/artifacts/:id/marks', async (ctx: AuthedContext) => {
    const mark = unwrapArtifact(
      await createMark(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
    );
    ctx.response.setStatusCode(httpStatusCode.created);
    return mark;
  });

  api.patch('/artifacts/:id/marks/:markId', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await editMark(
        ctx.state.userId,
        ctx.request.params?.['id'] ?? '',
        idParam(ctx, 'markId'),
        ctx.request.body,
      ),
    ),
  );

  api.post('/artifacts/:id/marks/:markId/undelete', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await undeleteMark(
        ctx.state.userId,
        ctx.request.params?.['id'] ?? '',
        idParam(ctx, 'markId'),
      ),
    ),
  );

  api.delete('/artifacts/:id/marks/:markId', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await deleteMark(ctx.state.userId, ctx.request.params?.['id'] ?? '', idParam(ctx, 'markId')),
    ),
  );

  api.get('/artifacts/:id/shares', async (ctx: AuthedContext) => {
    const artifactId = ctx.request.params?.['id'] ?? '';
    await takeInOutsideMarks({ artifactId, userId: ctx.state.userId });
    return unwrapArtifact(await listShares(ctx.state.userId, artifactId));
  });

  api.post('/artifacts/:id/shares', async (ctx: AuthedContext) => {
    const share = unwrapArtifact(
      await createShare(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
    );
    ctx.response.setStatusCode(httpStatusCode.created);
    return share;
  });

  api.patch('/artifacts/:id/shares/:shareId', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await updateShare(
        ctx.state.userId,
        ctx.request.params?.['id'] ?? '',
        ctx.request.params?.['shareId'] ?? '',
        ctx.request.body,
      ),
    ),
  );

  api.delete('/artifacts/:id/shares/:shareId', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await revokeShare(
        ctx.state.userId,
        ctx.request.params?.['id'] ?? '',
        ctx.request.params?.['shareId'] ?? '',
      ),
    ),
  );

  api.post('/artifacts/:id/shares/:shareId/republish', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await republishShare(
        ctx.state.userId,
        ctx.request.params?.['id'] ?? '',
        ctx.request.params?.['shareId'] ?? '',
      ),
    ),
  );
};
