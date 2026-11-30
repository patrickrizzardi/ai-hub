import type { QueryClient } from '@tanstack/react-query';

import type { BackupView } from '@shared/validation/Backup';

/** The one key the backup settings and last run are cached under. */
export const backupKey = ['backup'] as const;

/** A BackupView as a save answered or the hub pushed it: it replaces the cached one, with no refetch. */
export const swapBackup = (client: QueryClient, backup: BackupView): void => {
  client.setQueryData<BackupView>(backupKey, backup);
};
