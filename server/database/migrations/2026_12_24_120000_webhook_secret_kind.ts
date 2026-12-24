import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const countOf = async (transaction: Transaction, sql: string): Promise<number> => {
  const [row] = await sequelize.query<{ total: number }>(sql, {
    type: QueryTypes.SELECT,
    transaction,
  });
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error(`The count query returned no usable row, so nothing was changed: ${sql}`);
  }
  return row.total;
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server', 'mcp', 'webhook'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server', 'mcp', 'webhook'))`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  const secrets = await countOf(
    transaction,
    `WITH gone AS (DELETE FROM "secrets" WHERE "kind" = 'webhook' RETURNING 1)
     SELECT count(*)::int AS "total" FROM gone`,
  );
  const lines = await countOf(
    transaction,
    `WITH gone AS (DELETE FROM "secretEvents" WHERE "kind" = 'webhook' RETURNING 1)
     SELECT count(*)::int AS "total" FROM gone`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server', 'mcp'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server', 'mcp'))`,
  );
  if (secrets > 0 || lines > 0) {
    console.warn(
      `Webhook secret migration down: ${secrets} webhook secret(s) and ${lines} change log line(s) of kind 'webhook' are gone; the hub makes a new secret when it next registers a webhook.`,
    );
  }
};
