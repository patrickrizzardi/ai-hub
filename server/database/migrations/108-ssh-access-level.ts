import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The level of an agent's SSH access (modules/hostAccess/sshAccess.ts): `observe` lets the agent run
 * only the hub's fixed probes (ssh_probe), `admin` also lets it run any command (ssh). Every row,
 * base and layer, carries one. A row that exists before this migration was a grant of the free `ssh`
 * tool, so it becomes `admin` and the agent's behaviour does not change. The column has no default
 * once the rows are filled: a writer must name the level (the table refuses a row without one).
 *
 * An SSH access request (libraryChanges kind sshAccess, migration 106) that exists before this one
 * asked for the free `ssh` tool, so its stored `proposed` gains `"level": "admin"`: approving a
 * waiting one writes an admin layer, as it would have, and every stored request has the same shape.
 *
 * The down drops the column and takes `level` out of every stored request. A row at `observe` becomes a grant of the free `ssh` tool again, which
 * is more than it gave, so the down ends every live observe row first (revokedAt set to now) rather
 * than widen it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "sshAccess" ADD COLUMN "level" TEXT NOT NULL DEFAULT 'admin'`,
  );
  await run(transaction, 'ALTER TABLE "sshAccess" ALTER COLUMN "level" DROP DEFAULT');
  await run(
    transaction,
    `ALTER TABLE "sshAccess" ADD CONSTRAINT "sshAccess_level_check" CHECK ("level" IN ('observe', 'admin'))`,
  );
  await run(
    transaction,
    `UPDATE "libraryChanges" SET "proposed" = "proposed" || '{"level": "admin"}'::jsonb WHERE "kind" = 'sshAccess'`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `UPDATE "sshAccess" SET "revokedAt" = LEAST(now(), COALESCE("expiresAt", now()))
      WHERE "level" = 'observe' AND "revokedAt" IS NULL`,
  );
  await run(
    transaction,
    `UPDATE "libraryChanges" SET "proposed" = "proposed" - 'level' WHERE "kind" = 'sshAccess'`,
  );
  await run(
    transaction,
    `ALTER TABLE "sshAccess" DROP CONSTRAINT "sshAccess_level_check", DROP COLUMN "level"`,
  );
};
