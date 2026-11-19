import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * agents.maxTurns: the most turns one run of the agent may take, set by the owner. Null (every agent
 * from before this migration) means the hub's default of 50, the number every run had before the
 * setting existed, so no existing agent changes behaviour. The check bounds a set value to 1 to 200
 * (shared/validation/Agent.ts MAX_TURNS_MIN and MAX_TURNS_MAX): there is no unlimited setting.
 *
 * Only adds a nullable column and its check; the down drops both and every cap set with them.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "agents" ADD COLUMN "maxTurns" INTEGER,
       ADD CONSTRAINT "agents_maxTurns_check"
         CHECK ("maxTurns" IS NULL OR "maxTurns" BETWEEN 1 AND 200)`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "agents" DROP CONSTRAINT "agents_maxTurns_check", DROP COLUMN "maxTurns"`,
  );
};
