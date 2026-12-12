import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Drops sessions.ownerReply and its check (added by 157-session-owner-reply). The hub no longer
 * has a model read a session's last reply: "needs you" comes from mechanical signals only, so
 * nothing reads or writes the column.
 *
 * What the up loses is every stored verdict (waiting, done or unknown), which was only a cache of
 * a model's reading and cleared whenever a run opened. The down adds the column and its check back
 * with every row at null, as 157 made it.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       DROP CONSTRAINT "sessions_ownerReply_check",
       DROP COLUMN "ownerReply"`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       ADD COLUMN "ownerReply" TEXT,
       ADD CONSTRAINT "sessions_ownerReply_check"
         CHECK ("ownerReply" IN ('waiting', 'done', 'unknown'))`,
    { transaction },
  );
};
