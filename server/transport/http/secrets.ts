import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import { listEvents } from '../../modules/secrets/events';
import { importSecrets } from '../../modules/secrets/import';
import {
  createSecret,
  deleteSecret,
  listSecrets,
  testSecret,
  updateSecret,
} from '../../modules/secrets/store';
import type {
  SecretEventPage,
  SecretImportResult,
  SecretView,
} from '../../../shared/validation/Secret';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /secrets: the caller's sealed keys and tokens (modules/secrets/store.ts), shapes in
 * shared/validation/Secret.ts. No answer ever carries a secret's value: a value goes in on POST,
 * PATCH and import, and only the hub's own consumers read it back. The one exception is a plain
 * project variable (plain configuration, not a secret), whose view carries its value. Every write answers with the full view,
 * for the client to swap in without a refetch; a read by a consumer later (lastUsedAt) arrives as a
 * "row updated" message of kind 'secret'. Claude tokens are written through /accounts.
 *
 *   GET    /secrets?kind=&projectId=     SecretView[]
 *   POST   /secrets                      SecretCreate -> 201 SecretView
 *   GET    /secrets/events?projectId=&kind=&before=&limit=   SecretEventPage
 *   POST   /secrets/import               SecretImport -> { results: SecretImportResult[] }
 *   PATCH  /secrets/:id                  SecretPatch -> SecretView
 *   DELETE /secrets/:id                  204, or 409 { error, reasons } while something uses it
 *   POST   /secrets/:id/test             the GitHub token only -> SecretView with testResult
 */
export const registerSecretRoutes = (api: RouteGroup): void => {
  api.get('/secrets', async (ctx: AuthedContext): Promise<Array<SecretView>> =>
    listSecrets(ctx.state.userId, ctx.request.query),
  );

  api.post('/secrets', async (ctx: AuthedContext): Promise<SecretView> => {
    const secret = await createSecret(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return secret;
  });

  api.get('/secrets/events', async (ctx: AuthedContext): Promise<SecretEventPage> =>
    listEvents(ctx.state.userId, ctx.request.query),
  );

  api.post(
    '/secrets/import',
    async (ctx: AuthedContext): Promise<{ results: Array<SecretImportResult> }> => ({
      results: await importSecrets(ctx.state.userId, ctx.request.body),
    }),
  );

  api.patch('/secrets/:id', async (ctx: AuthedContext): Promise<SecretView> =>
    updateSecret(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/secrets/:id', async (ctx: AuthedContext): Promise<void> => {
    await deleteSecret(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.post('/secrets/:id/test', async (ctx: AuthedContext): Promise<SecretView> =>
    testSecret(ctx.state.userId, idParam(ctx)),
  );
};
