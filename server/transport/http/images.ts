import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { SessionFile } from '../../../shared/validation/SessionFile';
import type {
  SessionImage,
  SessionImageList,
  Upload,
} from '../../../shared/validation/SessionImage';
import {
  createUpload,
  deleteImage,
  deleteUpload,
  findUpload,
  listImages,
} from '../../modules/images/store';
import type { AuthedContext } from '../hooks/auth';
import { registerFileRoutes } from './files';

/*
 * A session's images, the JSON half (and the upload routes a file goes up through too, answering
 * `file` where an image answers `image`: shared/validation/SessionFile.ts) (shared/validation/SessionImage.ts has the whole contract;
 * modules/images/store.ts the rules): start an upload, ask where it is, abandon it, remove an
 * image not yet sent, and list the session's images. Each answers 404 for an upload, an image or a
 * session that is not the caller's. The bytes, a chunk going up and an image coming down, are not
 * here: the framework cannot carry raw bytes either way, so they go through the media listener
 * (modules/images/media.ts) at /api/v1/media.
 */
export const registerImageRoutes = (api: RouteGroup): void => {
  registerFileRoutes(api);

  api.post('/sessions/:id/uploads', async (ctx: AuthedContext): Promise<{ upload: Upload }> => {
    const upload = await createUpload(
      ctx.state.userId,
      ctx.request.params?.['id'] ?? '',
      ctx.request.body,
    );
    ctx.response.setStatusCode(httpStatusCode.created);
    return { upload };
  });

  api.get(
    '/uploads/:id',
    async (
      ctx: AuthedContext,
    ): Promise<{ upload: Upload } | { image: SessionImage } | { file: SessionFile }> =>
      findUpload(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.delete('/uploads/:id', async (ctx: AuthedContext): Promise<void> => {
    await deleteUpload(ctx.state.userId, ctx.request.params?.['id'] ?? '');
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.delete('/images/:id', async (ctx: AuthedContext): Promise<void> => {
    await deleteImage(ctx.state.userId, ctx.request.params?.['id'] ?? '');
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.get('/sessions/:id/images', async (ctx: AuthedContext): Promise<SessionImageList> => ({
    images: await listImages(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  }));
};
