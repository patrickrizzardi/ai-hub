import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Max turns becomes one hub setting. Adds the two columns of hubSettings that hold the new
 * settings (shared/validation/HubSettings.ts), both null until the owner stores a value:
 *  - maxTurns: the most turns one run of any agent may take; null means the default, 50 (it meant HUB_MAX_TURNS until migration 135)
 *  - refuseContextLimitWorkers: whether a session past the context nudge is refused a continuation
 *    when its agent dispatches no one; null means off (it meant the variable of that name until migration 135)
 * and drops agents.maxTurns (migration 113), with its check. A per-agent cap beside a hub-wide one
 * would be two caps for one safety net, and the owner chose to set it once for the hub.
 *
 * What the up loses: every per-agent cap that was set (a null cap, the default of every agent, loses
 * nothing). The live database held none (0 of 48 agents, read 2026-11-20; the step file states
 * it). Nothing re-applies a dropped value: every run now takes the hub's one value.
 *
 * The down re-adds agents.maxTurns and its check as 113 made them, with every agent back at null:
 * the dropped values cannot come back. It then drops the two hubSettings columns and whatever the
 * owner stored in them.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "hubSettings" ADD COLUMN "maxTurns" INTEGER,
       ADD COLUMN "refuseContextLimitWorkers" BOOLEAN`,
  );
  await run(
    transaction,
    `ALTER TABLE "agents" DROP CONSTRAINT "agents_maxTurns_check", DROP COLUMN "maxTurns"`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "agents" ADD COLUMN "maxTurns" INTEGER,
       ADD CONSTRAINT "agents_maxTurns_check"
         CHECK ("maxTurns" IS NULL OR "maxTurns" BETWEEN 1 AND 200)`,
  );
  await run(
    transaction,
    `ALTER TABLE "hubSettings" DROP COLUMN "refuseContextLimitWorkers", DROP COLUMN "maxTurns"`,
  );
};
