import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A session gets `pinnedAccountId`: the Claude account its owner pinned it to, which it and every
 * session below it run on (modules/sessions/account.ts resolves a turn's account: the session's own
 * pin, else the nearest pin above it, else its project's account, else the user's default). Null,
 * the value every existing session reads as, means no pin: the session follows its ancestors and
 * its project. That is a change for existing sessions: they used to keep the account they were
 * created on, and now each one re-resolves its account at the start of every turn, so a session
 * created under an older project assignment (or an older default) starts using the project's
 * current account, or the current default, on its next turn.
 *
 * The key carries userId, as every key between owned rows does, so a session can only be pinned to
 * an account of its own user. Deleting the account nulls the pin alone (Postgres 15+ column list),
 * so the session and its owner stay and it goes back to following its ancestors and project. The
 * partial index serves that SET NULL and "the sessions pinned to this account"; most sessions have
 * no pin, so it holds only the pinned ones. Postgres adds a nullable column without rewriting the
 * table. The down drops the column, its key and its index, and every pin with them.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" ADD COLUMN "pinnedAccountId" BIGINT`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_pinned_account_fkey"
     FOREIGN KEY ("pinnedAccountId", "userId") REFERENCES "accounts" ("id", "userId")
     ON DELETE SET NULL ("pinnedAccountId") ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "sessions_pinnedAccountId_idx" ON "sessions" ("pinnedAccountId")
     WHERE "pinnedAccountId" IS NOT NULL`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  // dropping the column drops its key and its index
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "pinnedAccountId"`, { transaction });
};
