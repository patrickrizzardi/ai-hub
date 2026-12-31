import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "projects" ADD COLUMN "pinPosition" INTEGER`);
  await run(
    transaction,
    `ALTER TABLE "projects"
       ADD CONSTRAINT "projects_pinPosition_check" CHECK ("pinPosition" IS NULL OR "pinPosition" >= 0)`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "projects_userId_pinPosition_key"
       ON "projects" ("userId", "pinPosition") WHERE "pinPosition" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP INDEX "projects_userId_pinPosition_key"`);
  await run(transaction, `ALTER TABLE "projects" DROP CONSTRAINT "projects_pinPosition_check"`);
  await run(transaction, `ALTER TABLE "projects" DROP COLUMN "pinPosition"`);
};
