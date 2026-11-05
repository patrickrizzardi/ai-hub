import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * runs."errorKind" takes `service` (shared/validation/Run.ts runErrorKinds): a run that failed
 * because a service its project attaches would not start or could not be reached, so its agent never
 * ran (modules/claude/turnAccess.ts turnServices). Until now such a run would have read `unknown`,
 * which tells the owner and the dispatching agent nothing about where to look.
 *
 * Redefines the one check that lists the kinds; no row is rewritten, since no run before this has
 * the kind. The down puts the old list back, and first rewrites every `service` run to `unknown` (the
 * old list's "anything else"), keeping its `error` text, which says what failed, and prints how many
 * it rewrote; it locks runs first, so no run closes as `service` between the rewrite and the check.
 *
 * Deploy order: stop the hub, migrate, start the new hub. The redefined check takes an ACCESS
 * EXCLUSIVE lock on runs and scans it, and the code before this migration does not know the kind;
 * either direction waits at most 10 s for its lock (lock_timeout) rather than queue behind a running
 * hub.
 */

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
  'unknown',
];

const check = (kinds: ReadonlyArray<string>): string =>
  `ADD CONSTRAINT "runs_errorKind_check" CHECK ("errorKind" IS NULL OR "errorKind" IN (${kinds
    .map((kind) => `'${kind}'`)
    .join(', ')}))`;

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`SET LOCAL lock_timeout = '10s'`, { transaction });
  await sequelize.query(
    `ALTER TABLE "runs" DROP CONSTRAINT "runs_errorKind_check", ${check([...KINDS, 'service'])}`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`SET LOCAL lock_timeout = '10s'`, { transaction });
  await sequelize.query('LOCK TABLE "runs" IN SHARE ROW EXCLUSIVE MODE', { transaction });
  const [row] = await sequelize.query<{ n: number }>(
    `WITH rewritten AS (
       UPDATE "runs" SET "errorKind" = 'unknown' WHERE "errorKind" = 'service' RETURNING 1)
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
      `Migration 77 down: if this rollback commits, ${rewritten} ${rewritten === 1 ? 'run' : 'runs'} of kind 'service' ${rewritten === 1 ? 'reads' : 'read'} 'unknown', each keeping its error text.`,
    );
  }
};
