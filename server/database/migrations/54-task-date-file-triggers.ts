import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Two more kinds of trigger on a parked card (shared/validation/Board.ts, modules/board/triggers.ts):
 * 'date', which fires once its time has come, and 'fileChange', which fires when a commit touching a
 * path lands on the main branch of the card's project workspace.
 *
 * The up widens tasks_triggerKind_check (migration 52) to take both, under the same name, and adds
 * three columns, each null on every existing row:
 *  - triggerAt: the time a date trigger fires at;
 *  - triggerPath: the repository-relative path or glob a file trigger watches;
 *  - triggerSinceSha: the commit the workspace's main branch pointed at when the file trigger was
 *    set (or the empty tree, for a branch with no commit yet), so only later commits count, across
 *    a hub restart.
 * Three checks hold each column to its kind: triggerAt is set exactly on a date trigger, and
 * triggerPath and triggerSinceSha exactly on a file trigger, the sha as 40 lowercase hex digits. A
 * card with no trigger kind has none of them. A partial index serves the trigger sweep's read of
 * the parked cards still waiting on a date or file trigger. No existing row changes.
 *
 * The down refuses while any card holds a date or file trigger: the narrow check cannot take them,
 * and deleting a user's cards or quietly rewriting their triggers is not a rollback's call. Clear
 * those triggers (or move the cards out of parked and clear them) first, with the older code
 * deployed, then run the down. It drops the index, the checks and the columns and restores the
 * narrow kind check.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks"
       ADD COLUMN "triggerAt" TIMESTAMP WITH TIME ZONE,
       ADD COLUMN "triggerPath" TEXT,
       ADD COLUMN "triggerSinceSha" TEXT,
       DROP CONSTRAINT "tasks_triggerKind_check",
       ADD CONSTRAINT "tasks_triggerKind_check"
         CHECK ("triggerKind" IN ('text', 'cardDone', 'date', 'fileChange')),
       ADD CONSTRAINT "tasks_trigger_at" CHECK (
         ("triggerAt" IS NOT NULL) = COALESCE("triggerKind" = 'date', false)),
       ADD CONSTRAINT "tasks_trigger_path" CHECK (
         ("triggerPath" IS NOT NULL) = COALESCE("triggerKind" = 'fileChange', false)),
       ADD CONSTRAINT "tasks_trigger_since" CHECK (
         ("triggerSinceSha" IS NOT NULL) = COALESCE("triggerKind" = 'fileChange', false)
         AND ("triggerSinceSha" IS NULL OR "triggerSinceSha" ~ '^[0-9a-f]{40}$'))`,
  );
  await run(
    transaction,
    `CREATE INDEX "tasks_pending_timed_triggers" ON "tasks" ("triggerKind", "triggerAt")
       WHERE "status" = 'parked' AND "triggerFiredAt" IS NULL
         AND "triggerKind" IN ('date', 'fileChange')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const rows = await sequelize.query<{ n: string }>(
    `SELECT count(*) AS "n" FROM "tasks" WHERE "triggerKind" IN ('date', 'fileChange')`,
    { type: QueryTypes.SELECT, transaction },
  );
  const n = Number(rows[0]?.n ?? 0);
  if (n > 0) {
    throw new Error(
      `Migration 54 down: ${n} card(s) hold a date or file trigger, which the narrow trigger check cannot take. Clear those triggers first.`,
    );
  }
  await run(transaction, `DROP INDEX "tasks_pending_timed_triggers"`);
  await run(
    transaction,
    `ALTER TABLE "tasks"
       DROP CONSTRAINT "tasks_trigger_at",
       DROP CONSTRAINT "tasks_trigger_path",
       DROP CONSTRAINT "tasks_trigger_since",
       DROP CONSTRAINT "tasks_triggerKind_check",
       ADD CONSTRAINT "tasks_triggerKind_check" CHECK ("triggerKind" IN ('text', 'cardDone')),
       DROP COLUMN "triggerAt",
       DROP COLUMN "triggerPath",
       DROP COLUMN "triggerSinceSha"`,
  );
};
