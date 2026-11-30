import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The backup banner's data (docs/backup.md): two columns on the one backupSettings row (migration 137).
 *
 *  - lastSuccessSizeBytes is the size of the last backup that succeeded. The lastRun* columns hold
 *    the last run, so a failed run overwrites them; this one is written only by a success, so it
 *    survives a failure and is what the banner measures a running upload against. Filled here from
 *    the last run when that run succeeded; null until a run has succeeded.
 *  - lastRunUploadedBytes is how many bytes the running upload has sent so far; null when no run is
 *    going.
 *
 * No existing value is rewritten or removed. The down drops both columns, with the size of the last
 * success in them.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "backupSettings"
       ADD COLUMN "lastSuccessSizeBytes" BIGINT CHECK ("lastSuccessSizeBytes" >= 0),
       ADD COLUMN "lastRunUploadedBytes" BIGINT CHECK ("lastRunUploadedBytes" >= 0)`,
  );
  await run(
    transaction,
    `UPDATE "backupSettings" SET "lastSuccessSizeBytes" = "lastRunSizeBytes"
      WHERE "lastRunResult" = 'succeeded'`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "backupSettings" DROP COLUMN "lastRunUploadedBytes", DROP COLUMN "lastSuccessSizeBytes"`,
  );
};
