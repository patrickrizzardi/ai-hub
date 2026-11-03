import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * runs."errorKind": which class of failure ended a run (shared/validation/Run.ts runErrorKinds),
 * beside the short reason `error` already holds. Until now a failed run said "The run failed" for
 * every error the hub did not write itself, so an overloaded API, a rate limit, a crash and a full
 * context all read the same to the owner and to the agent that dispatched it
 * (modules/sessions/runLog.ts writes it, modules/claude/runError.ts classifies it).
 *
 * What the database refuses on its own: a kind outside the list; a kind on any run but a failed or
 * a stalled one (which also keeps it off an open run, whose outcome is null). A failed or stalled
 * run may have no kind: every run closed before this migration has none, and the column is not
 * filled in for them, since the real error was never kept.
 *
 * Adds one nullable column with no default, so no row is rewritten. The down drops the column and
 * destroys every run's failure kind; the reasons in `error` stay. Code from before 67 reads none of
 * it, so a rollback to that code goes through this down.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "runs"
       ADD COLUMN "errorKind" TEXT,
       ADD CONSTRAINT "runs_errorKind_check" CHECK ("errorKind" IS NULL OR "errorKind" IN (
         'overloaded', 'rate_limit', 'auth', 'context_overflow', 'max_turns', 'api_error',
         'tool_error', 'crash', 'restart', 'stall', 'no_result', 'unknown')),
       ADD CONSTRAINT "runs_errorKind_outcome" CHECK (
         "errorKind" IS NULL OR COALESCE("outcome" IN ('failed', 'stalled'), false))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "runs"
       DROP CONSTRAINT "runs_errorKind_outcome",
       DROP CONSTRAINT "runs_errorKind_check",
       DROP COLUMN "errorKind"`,
    { transaction },
  );
};
