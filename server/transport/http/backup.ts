import type { RouteGroup } from 'yinzerflow';
import type { BackupView } from '../../../shared/validation/Backup';
import { unwrapBackup } from '../../modules/backup/errors';
import { findBackup, updateBackup } from '../../modules/backup/settings';
import type { AuthedContext } from '../hooks/auth';

/*
 * /backup: the database backup's settings and the status of its last run (shared/validation/Backup.ts
 * has the shapes and the rules, modules/backup/ the rest). Hub admin only: the module refuses
 * every other caller with the same 403 whatever the configuration, on every route, so the check is
 * not left to this layer. A PATCH answers the redacted view whole, which the client swaps into its
 * state; a run's start and end reach the admin's clients as a rowUpdated 'backup'.
 */
export const registerBackupRoutes = (api: RouteGroup): void => {
  api.get('/backup', async (ctx: AuthedContext): Promise<BackupView> =>
    unwrapBackup(await findBackup(ctx.state.userId)),
  );

  api.patch('/backup', async (ctx: AuthedContext): Promise<BackupView> =>
    unwrapBackup(await updateBackup(ctx.state.userId, ctx.request.body)),
  );
};
