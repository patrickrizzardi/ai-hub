import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * sessions.ownerReply: what a Haiku read of the session's last reply made of it, kept so the
 * session list can light a session that waits on the owner after its run has ended
 * (modules/sessions/ownerReply.ts). `waiting`: the reply asks the owner for something. `done`: it
 * needs nothing. `unknown`: the read failed, which is never taken for `done`. Null: no verdict
 * (never read, or cleared when the owner's next message or a new run began).
 *
 * Nullable with no default, so every existing row keeps no verdict and no row changes. The down
 * drops the column and the check with it; the verdict is derived from a reply, so nothing else is
 * lost.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       ADD COLUMN "ownerReply" TEXT,
       ADD CONSTRAINT "sessions_ownerReply_check"
         CHECK ("ownerReply" IN ('waiting', 'done', 'unknown'))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       DROP CONSTRAINT "sessions_ownerReply_check",
       DROP COLUMN "ownerReply"`,
    { transaction },
  );
};
