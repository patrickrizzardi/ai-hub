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
 * old list's "anything else"), keeping its `error` text, which says what failed.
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
  await sequelize.query(
    `ALTER TABLE "runs" DROP CONSTRAINT "runs_errorKind_check", ${check([...KINDS, 'service'])}`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`UPDATE "runs" SET "errorKind" = 'unknown' WHERE "errorKind" = 'service'`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "runs" DROP CONSTRAINT "runs_errorKind_check", ${check(KINDS)}`,
    {
      transaction,
    },
  );
};
