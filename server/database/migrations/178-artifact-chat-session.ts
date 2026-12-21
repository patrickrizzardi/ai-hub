import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifacts"
       ADD COLUMN "chatSessionId" UUID,
       ADD CONSTRAINT "artifacts_chatSession_fkey" FOREIGN KEY ("chatSessionId", "userId")
         REFERENCES "sessions" ("id", "userId")
         ON DELETE SET NULL ("chatSessionId") ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifacts_chatSessionId" ON "artifacts" ("chatSessionId")
       WHERE "chatSessionId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP INDEX "artifacts_chatSessionId"`);
  await run(
    transaction,
    `ALTER TABLE "artifacts"
       DROP CONSTRAINT "artifacts_chatSession_fkey",
       DROP COLUMN "chatSessionId"`,
  );
};
