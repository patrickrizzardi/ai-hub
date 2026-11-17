import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Detached runs of the ssh tool (card #427): a detached command keeps running on the server after
 * the hub's connection ends, and the hub collects its result later, even after a restart. The row of
 * hostCommands (migration 103) that logs it is the hub's only record of the run, so it gets the name
 * of the job's folder on the server:
 *
 *  - `jobId` (UUID, null on every command that is not detached): made by the hub before the row is
 *    written, unique across the table because the same server may be reached from more than one hub.
 *    Only a row with a jobId may be a detached one (`hostCommands_jobId_check`).
 *  - An index over the rows still waiting for a result, so the collector's read at each tick and at
 *    start touches only those.
 *
 * Only adds a column and two indexes; no row is rewritten. The down drops them. A detachedPending
 * row would lose the only way to its result with the column, so the down marks each interrupted
 * first (a row that is no longer collected is exactly that), which keeps hostCommands_finished_check.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "hostCommands"
       ADD COLUMN "jobId" UUID,
       ADD CONSTRAINT "hostCommands_jobId_check" CHECK ("jobId" IS NULL OR "detached")`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "hostCommands_jobId" ON "hostCommands" ("jobId") WHERE "jobId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "hostCommands_detachedPending" ON "hostCommands" ("id")
       WHERE "status" = 'detachedPending'`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `UPDATE "hostCommands" SET "status" = 'interrupted', "finishedAt" = now()
      WHERE "status" = 'detachedPending'`,
  );
  await run(transaction, 'DROP INDEX "hostCommands_detachedPending"');
  await run(transaction, 'DROP INDEX "hostCommands_jobId"');
  await run(
    transaction,
    `ALTER TABLE "hostCommands" DROP CONSTRAINT "hostCommands_jobId_check", DROP COLUMN "jobId"`,
  );
};
