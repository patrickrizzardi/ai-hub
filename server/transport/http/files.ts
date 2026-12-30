import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import type { SessionFileList } from '../../../shared/validation/SessionFile';
import { deleteFile, listFiles } from '../../modules/files/store';
import type { AuthedContext } from '../hooks/auth';
import { stringParam } from './params';

/*
 * A session's files, the JSON half (shared/validation/SessionFile.ts has the whole contract;
 * modules/files/store.ts the rules): remove a file not yet sent, and list the session's files. The
 * upload that makes a file is the image upload's (transport/http/images.ts), and the bytes go
 * through the media listener (modules/images/media.ts). Each answers 404 for a file or a session
 * that is not the caller's.
 */
export const registerFileRoutes = (api: RouteGroup): void => {
  api.delete('/files/:id', async (ctx: AuthedContext): Promise<void> => {
    await deleteFile(ctx.state.userId, stringParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.get('/sessions/:id/files', async (ctx: AuthedContext): Promise<SessionFileList> => ({
    files: await listFiles(ctx.state.userId, stringParam(ctx)),
  }));
};
