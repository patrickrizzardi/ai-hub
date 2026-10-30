import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A third session mode, 'brief' (sessions.mode, shared/validation/Session.ts SessionMode): a
 * delegate dispatched along a delegate line whose back brief switch is on, writing its back brief
 * until its dispatcher approves it, which turns the session to 'work'. Only the check constraint
 * changes; no row is in the new mode yet, so nothing is rewritten.
 *
 * The down migration turns any brief session to 'work' before narrowing the check back, since a
 * brief row would fail it: such a session then runs unrestricted, as every session did before
 * back briefs existed.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult', 'brief'))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`UPDATE "sessions" SET "mode" = 'work' WHERE "mode" = 'brief'`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult'))`,
    { transaction },
  );
};
