import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * agents.continuePastContextLimit: whether a session of the agent whose context has crossed the
 * hub's context limit (sessions.contextNudgedAt is set) may still be sent to with dispatch_agent:
 * 'allowed' or 'refused'. The owner sets it; every agent from before this migration is 'allowed',
 * the behaviour every dispatch had before the setting existed, so no existing agent changes.
 *
 * Only adds a column with a default and its check; the down drops both and every setting with them.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "agents" ADD COLUMN "continuePastContextLimit" TEXT NOT NULL DEFAULT 'allowed',
       ADD CONSTRAINT "agents_continuePastContextLimit_check"
         CHECK ("continuePastContextLimit" IN ('allowed', 'refused'))`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "agents" DROP CONSTRAINT "agents_continuePastContextLimit_check", DROP COLUMN "continuePastContextLimit"`,
  );
};
