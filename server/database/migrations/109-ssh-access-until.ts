import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * How long an SSH grant lasts (modules/hostAccess/sshAccess.ts, shared/validation/SshAccess.ts): its
 * `until` is one of `hours` (expiresAt is the end), `none` (no time limit), `task` (until the board
 * card taskId is done or cancelled) or `plan` (until the board plan planId is). Every row, base and
 * layer, carries one. A row from before this migration becomes `hours` when it has an expiresAt and
 * `none` when it has none, so nothing about it changes; its `hours` is the whole hours between its
 * createdAt and expiresAt, held to 1..720 (a grant made through the routes is exactly that). Only an
 * `hours` row has hours and an expiresAt (sshAccess_until_check), and a row names a card or plan
 * exactly when its `until` says so. Both
 * keys pair the card or plan with userId, so a grant can only name the user's own, and deleting the
 * card, the plan or the user deletes the grant (the command log's grantId is SET NULL).
 *
 * A grant of a card or plan ends for good when the card or plan reaches done or cancelled, and
 * reopening it must not bring the access back, so the database does it in the same transaction as
 * the move: an AFTER UPDATE trigger on tasks.status and on boardPlans.status sets revokedAt on every
 * unrevoked grant of that card or plan. It is a trigger, not code in the board, because no code path
 * can then move a card to done without it (setStatus, a plan edit, an agent's archive_plan and any
 * later writer all reach the same trigger). A grant made against a card the moment it finishes is
 * kept honest by the writer, which locks the card row (FOR SHARE) before it inserts.
 *
 * A request for SSH access (libraryChanges kind sshAccess, migration 106) that exists before this
 * one asked for hours, so its stored `proposed` gains `until`: { kind: 'hours', hours } or
 * { kind: 'none' } from its `hours`, the stored `hours` staying.
 *
 * The down removes both triggers and the columns. A live grant of a card or plan would turn into a
 * grant with no time limit, which is more than it gave, so the down ends every unrevoked one first
 * (revokedAt set to now), and withdraws every waiting request for a card or plan (it would ask for no
 * limit, more than it asked), saying why in decisionNote. Every stored request loses `until`.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const FINISHED = `('done', 'cancelled')`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "sshAccess"
       ADD COLUMN "until" TEXT NOT NULL DEFAULT 'none',
       ADD COLUMN "hours" INTEGER,
       ADD COLUMN "taskId" BIGINT,
       ADD COLUMN "planId" BIGINT`,
  );
  await run(
    transaction,
    `UPDATE "sshAccess" SET "until" = CASE WHEN "expiresAt" IS NULL THEN 'none' ELSE 'hours' END`,
  );
  await run(
    transaction,
    `UPDATE "sshAccess"
        SET "hours" = GREATEST(1, LEAST(720, round(extract(epoch FROM "expiresAt" - "createdAt") / 3600)))
      WHERE "until" = 'hours'`,
  );
  await run(transaction, 'ALTER TABLE "sshAccess" ALTER COLUMN "until" DROP DEFAULT');
  await run(
    transaction,
    `ALTER TABLE "sshAccess"
       ADD CONSTRAINT "sshAccess_until_check" CHECK (
         "until" IN ('hours', 'none', 'task', 'plan')
         AND ("until" = 'hours') = ("expiresAt" IS NOT NULL)
         AND ("until" = 'hours') = ("hours" IS NOT NULL)
         AND ("hours" IS NULL OR "hours" BETWEEN 1 AND 720)
         AND ("until" = 'task') = ("taskId" IS NOT NULL)
         AND ("until" = 'plan') = ("planId" IS NOT NULL)),
       ADD CONSTRAINT "sshAccess_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       ADD CONSTRAINT "sshAccess_plan_fkey" FOREIGN KEY ("planId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE`,
  );
  // the trigger's lookup, and the cascade from a deleted card or plan
  await run(
    transaction,
    `CREATE INDEX "sshAccess_taskId" ON "sshAccess" ("taskId") WHERE "taskId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "sshAccess_planId" ON "sshAccess" ("planId") WHERE "planId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE FUNCTION "sshAccess_end_with_task"() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       UPDATE "sshAccess" SET "revokedAt" = now() WHERE "taskId" = NEW."id" AND "revokedAt" IS NULL;
       RETURN NULL;
     END $$`,
  );
  await run(
    transaction,
    `CREATE TRIGGER "tasks_end_ssh_access" AFTER UPDATE OF "status" ON "tasks"
       FOR EACH ROW WHEN (NEW."status" IN ${FINISHED} AND OLD."status" IS DISTINCT FROM NEW."status")
       EXECUTE FUNCTION "sshAccess_end_with_task"()`,
  );
  await run(
    transaction,
    `CREATE FUNCTION "sshAccess_end_with_plan"() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       UPDATE "sshAccess" SET "revokedAt" = now() WHERE "planId" = NEW."id" AND "revokedAt" IS NULL;
       RETURN NULL;
     END $$`,
  );
  await run(
    transaction,
    `CREATE TRIGGER "boardPlans_end_ssh_access" AFTER UPDATE OF "status" ON "boardPlans"
       FOR EACH ROW WHEN (NEW."status" IN ${FINISHED} AND OLD."status" IS DISTINCT FROM NEW."status")
       EXECUTE FUNCTION "sshAccess_end_with_plan"()`,
  );

  await run(
    transaction,
    `UPDATE "libraryChanges"
        SET "proposed" = "proposed" || jsonb_build_object('until',
          CASE WHEN "proposed"->'hours' = 'null'::jsonb OR "proposed"->'hours' IS NULL
               THEN jsonb_build_object('kind', 'none')
               ELSE jsonb_build_object('kind', 'hours', 'hours', "proposed"->'hours') END)
      WHERE "kind" = 'sshAccess'`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `UPDATE "libraryChanges"
        SET "status" = 'withdrawn', "decidedAt" = now(),
            "decisionNote" = 'The hub was rolled back to a version that cannot end access with a card or plan'
      WHERE "kind" = 'sshAccess' AND "status" = 'pending'
        AND "proposed"->'until'->>'kind' IN ('task', 'plan')`,
  );
  await run(
    transaction,
    `UPDATE "libraryChanges" SET "proposed" = "proposed" - 'until' WHERE "kind" = 'sshAccess'`,
  );
  await run(
    transaction,
    `UPDATE "sshAccess" SET "revokedAt" = now() WHERE "until" IN ('task', 'plan') AND "revokedAt" IS NULL`,
  );
  await run(transaction, 'DROP TRIGGER "boardPlans_end_ssh_access" ON "boardPlans"');
  await run(transaction, 'DROP FUNCTION "sshAccess_end_with_plan"()');
  await run(transaction, 'DROP TRIGGER "tasks_end_ssh_access" ON "tasks"');
  await run(transaction, 'DROP FUNCTION "sshAccess_end_with_task"()');
  await run(transaction, 'DROP INDEX "sshAccess_planId"');
  await run(transaction, 'DROP INDEX "sshAccess_taskId"');
  await run(
    transaction,
    `ALTER TABLE "sshAccess"
       DROP CONSTRAINT "sshAccess_plan_fkey",
       DROP CONSTRAINT "sshAccess_task_fkey",
       DROP CONSTRAINT "sshAccess_until_check",
       DROP COLUMN "planId",
       DROP COLUMN "taskId",
       DROP COLUMN "hours",
       DROP COLUMN "until"`,
  );
};
