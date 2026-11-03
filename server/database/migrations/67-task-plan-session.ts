import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Which planning session filed a card (server/modules/planning/): tasks.planSessionId, set by the
 * hub only, when a session files a confirmation card for its leader (rapid.ts fileForLeader). It
 * is what tells a session's own confirmation cards from any other card on its plan when the
 * session is abandoned (sessions.ts abandonSession): a notes prefix cannot, since any agent may
 * write one, and the answers a session stores lose earlier card ids when a question is answered
 * again.
 *
 * The key carries userId like the board's other keys (migration 52), so a card can only name its
 * own user's session; deleting the session nulls only this column. Cards from before this
 * migration are filled in from the card ids that the stored O1 and O12 answers of a session hold
 * (the questions that file such cards), so a session still open when this deploys is abandoned
 * the same way as one started after it. A card whose id no stored answer holds (an earlier O1
 * answer replaced by a later one) stays null and counts as someone else's.
 *
 * Adds one nullable column, a key and an index. The down drops them and with them the record of
 * which session filed each card; code from before 67 reads none of it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "tasks" ADD COLUMN "planSessionId" BIGINT`);
  await run(
    transaction,
    `ALTER TABLE "tasks" ADD CONSTRAINT "tasks_planSession_fkey"
       FOREIGN KEY ("planSessionId", "userId") REFERENCES "planSessions" ("id", "userId")
       ON DELETE SET NULL ("planSessionId") ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "tasks_planSessionId" ON "tasks" ("planSessionId")
       WHERE "planSessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `UPDATE "tasks" t SET "planSessionId" = a."planSessionId"
       FROM "planAnswers" a
      WHERE a."userId" = t."userId" AND a."questionKey" IN ('O1', 'O12')
        AND jsonb_typeof(a."answer"->'taskId') = 'number'
        AND (a."answer"->>'taskId')::BIGINT = t."id"`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP INDEX "tasks_planSessionId"`);
  await run(
    transaction,
    `ALTER TABLE "tasks" DROP CONSTRAINT "tasks_planSession_fkey", DROP COLUMN "planSessionId"`,
  );
};
