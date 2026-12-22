import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const KINDS = [
  'overloaded',
  'rate_limit',
  'auth',
  'context_overflow',
  'max_turns',
  'api_error',
  'tool_error',
  'crash',
  'restart',
  'stall',
  'no_result',
  'service',
  'unknown',
];

const check = (kinds: ReadonlyArray<string>): string =>
  `ADD CONSTRAINT "runs_errorKind_check" CHECK ("errorKind" IS NULL OR "errorKind" IN (${kinds
    .map((kind) => `'${kind}'`)
    .join(', ')}))`;

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`SET LOCAL lock_timeout = '10s'`, { transaction });
  await sequelize.query(
    `ALTER TABLE "runs" DROP CONSTRAINT "runs_errorKind_check", ${check([...KINDS, 'conversation_missing'])}`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`SET LOCAL lock_timeout = '10s'`, { transaction });
  await sequelize.query('LOCK TABLE "runs" IN SHARE ROW EXCLUSIVE MODE', { transaction });
  const [row] = await sequelize.query<{ n: number }>(
    `WITH rewritten AS (
       UPDATE "runs" SET "errorKind" = 'unknown' WHERE "errorKind" = 'conversation_missing' RETURNING 1)
     SELECT count(*)::int AS "n" FROM rewritten`,
    { type: QueryTypes.SELECT, transaction },
  );
  await sequelize.query(
    `ALTER TABLE "runs" DROP CONSTRAINT "runs_errorKind_check", ${check(KINDS)}`,
    { transaction },
  );
  const rewritten = row?.n ?? 0;
  if (rewritten > 0) {
    console.warn(
      `Migration 2026_12_22_170000_run_error_conversation_missing down: if this rollback commits, ${rewritten} ${rewritten === 1 ? 'run' : 'runs'} of kind 'conversation_missing' ${rewritten === 1 ? 'reads' : 'read'} 'unknown', each keeping its error text.`,
    );
  }
};
