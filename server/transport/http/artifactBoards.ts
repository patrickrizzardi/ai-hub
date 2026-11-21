import type { RouteGroup } from 'yinzerflow';
import { getBoard, listBoards, patchFrame } from '../../modules/artifacts/boards';
import { unwrapArtifact } from '../../modules/artifacts/errors';
import type { AuthedContext } from '../hooks/auth';

/*
 * /artifact-boards: a thin layer for the owner's boards (shared/validation/ArtifactBoard.ts), as
 * http/artifacts.ts is for artifacts. Each handler calls one module function with the user's id,
 * so a board of someone else is a 404, and returns the row. Boards are made, and frames added and
 * removed, by agents' tools, never here; the owner drags and resizes (PATCH). Content and marks
 * stay on the /artifacts routes. A change reaches the owner's other tabs as a 'rowUpdated'
 * artifactBoard message.
 */

export const registerArtifactBoardRoutes = (api: RouteGroup): void => {
  // ?projectId=<id>|none; no projectId lists every board. Rows carry the frame count, not the frames.
  api.get('/artifact-boards', async (ctx: AuthedContext) =>
    unwrapArtifact(await listBoards(ctx.state.userId, ctx.request.query)),
  );

  api.get('/artifact-boards/:id', async (ctx: AuthedContext) =>
    unwrapArtifact(await getBoard(ctx.state.userId, ctx.request.params?.['id'] ?? '')),
  );

  // {x?, y?, width?, height?}, at least one; answers the full board
  api.patch('/artifact-boards/:id/frames/:artifactId', async (ctx: AuthedContext) =>
    unwrapArtifact(
      await patchFrame(
        ctx.state.userId,
        ctx.request.params?.['id'] ?? '',
        ctx.request.params?.['artifactId'] ?? '',
        ctx.request.body,
      ),
    ),
  );
};
