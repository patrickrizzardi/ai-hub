import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The planning foundation (shared/validation/Board.ts, shared/validation/Lesson.ts,
 * modules/board/plans.ts and lessons.ts): the plan record's fields, and the lessons an after action
 * review writes.
 *
 * boardPlans gains its level, style and rigor, a parent plan and the plan it supersedes, the OPORD
 * paragraphs (from which the board module renders `body`), where its intent came from (quoted from
 * an owner message, or approved), its style's own fields, its measures and its time and cost
 * budget. Every column is nullable or has a constant default, so the plans written before this
 * migration and the create path that names none of them keep working, and Postgres adds them
 * without rewriting the table. `style` and the JSON shapes are checked in shared code, not here:
 * styles are added as data. The parent and supersedes keys carry userId like every key between
 * owned rows, so a plan can only name its own user's plans, and deleting the plan they name nulls
 * only that column. intentMessageId names a stored transcript entry (sessionMessages, which has no
 * userId; the board module checks the entry is in one of the user's sessions) and is nulled when
 * that entry goes.
 *
 * lessons is one row per lesson, owned by its user like the board's rows. The keys to the card and
 * session it came from, and to the agents that wrote and reviewed it, null their own column when
 * that row goes: a lesson is never deleted, and an archived one keeps its reason. lessonPlans links
 * a lesson to plans: exactly one `from` plan, written with the lesson (the database refuses a
 * second; the board module writes the first in the same transaction), and any number of `applied`
 * plans. A plan that a lesson links to cannot be deleted, so a lesson never loses the plan it came
 * from. That key is checked at commit (deferred), not per statement: deleting the user cascades to
 * plans and to lessons as separate steps, and the plans go first, so a check per statement would
 * refuse the user's own delete while its links were still on their way out.
 *
 * What the database refuses on its own: a level, rigor, intent source, change target kind, status,
 * link kind or reviewer kind outside its list; a plan that is its own parent or supersedes itself;
 * a negative budget; measures that are not a JSON array, or paragraphs or style fields that are
 * not a JSON object; an archived lesson with no reason; a reviewer agent on a lesson reviewed by
 * the owner; a pending or parked lesson with a reviewer, or a reviewed one without.
 *
 * The down drops the two tables and the new columns; nothing else is touched.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans"
       ADD COLUMN "level" TEXT,
       ADD COLUMN "style" TEXT,
       ADD COLUMN "rigor" TEXT NOT NULL DEFAULT 'standard',
       ADD COLUMN "parentPlanId" BIGINT,
       ADD COLUMN "supersedesPlanId" BIGINT,
       ADD COLUMN "paragraphs" JSONB,
       ADD COLUMN "intentSource" TEXT,
       ADD COLUMN "intentMessageId" BIGINT,
       ADD COLUMN "styleFields" JSONB,
       ADD COLUMN "measures" JSONB NOT NULL DEFAULT '[]',
       ADD COLUMN "budgetMinutes" INTEGER,
       ADD COLUMN "budgetCostUsd" NUMERIC,
       ADD CONSTRAINT "boardPlans_level_check"
         CHECK ("level" IN ('strategic', 'operational', 'tactical')),
       ADD CONSTRAINT "boardPlans_rigor_check" CHECK ("rigor" IN ('standard', 'precision')),
       ADD CONSTRAINT "boardPlans_intentSource_check"
         CHECK ("intentSource" IN ('quoted', 'approved')),
       ADD CONSTRAINT "boardPlans_parent_differs" CHECK ("parentPlanId" <> "id"),
       ADD CONSTRAINT "boardPlans_supersedes_differs" CHECK ("supersedesPlanId" <> "id"),
       ADD CONSTRAINT "boardPlans_budget_check"
         CHECK ("budgetMinutes" >= 0 AND "budgetCostUsd" >= 0),
       ADD CONSTRAINT "boardPlans_measures_array" CHECK (jsonb_typeof("measures") = 'array'),
       ADD CONSTRAINT "boardPlans_paragraphs_object"
         CHECK (jsonb_typeof("paragraphs") = 'object'),
       ADD CONSTRAINT "boardPlans_styleFields_object"
         CHECK (jsonb_typeof("styleFields") = 'object'),
       ADD CONSTRAINT "boardPlans_parent_fkey" FOREIGN KEY ("parentPlanId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE SET NULL ("parentPlanId") ON UPDATE CASCADE,
       ADD CONSTRAINT "boardPlans_supersedes_fkey" FOREIGN KEY ("supersedesPlanId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE SET NULL ("supersedesPlanId") ON UPDATE CASCADE,
       ADD CONSTRAINT "boardPlans_intentMessage_fkey" FOREIGN KEY ("intentMessageId")
         REFERENCES "sessionMessages" ("id") ON DELETE SET NULL ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "boardPlans_parentPlanId" ON "boardPlans" ("parentPlanId")
       WHERE "parentPlanId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "boardPlans_supersedesPlanId" ON "boardPlans" ("supersedesPlanId")
       WHERE "supersedesPlanId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "boardPlans_intentMessageId" ON "boardPlans" ("intentMessageId")
       WHERE "intentMessageId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE TABLE "lessons" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "class" TEXT NOT NULL,
       "cause" TEXT NOT NULL,
       "appliesWhen" TEXT NOT NULL,
       "changeTargetKind" TEXT NOT NULL,
       "changeTarget" TEXT NOT NULL,
       "endState" TEXT NOT NULL,
       "cost" TEXT,
       "instanceTaskId" BIGINT,
       "instanceSessionId" UUID,
       "status" TEXT NOT NULL DEFAULT 'pending',
       "statusReason" TEXT,
       "writtenByAgentId" BIGINT,
       "reviewedByKind" TEXT,
       "reviewedByAgentId" BIGINT,
       "version" INTEGER NOT NULL DEFAULT 1,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "lessons_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "lessons_changeTargetKind_check" CHECK (
         "changeTargetKind" IN ('planQuestion', 'rule', 'runbook', 'agent', 'tool', 'check')),
       CONSTRAINT "lessons_status_check" CHECK (
         "status" IN ('pending', 'approved', 'parked', 'applied', 'archived')),
       CONSTRAINT "lessons_reviewedByKind_check" CHECK ("reviewedByKind" IN ('owner', 'agent')),
       CONSTRAINT "lessons_archived_reason" CHECK (
         "status" <> 'archived' OR "statusReason" IS NOT NULL),
       CONSTRAINT "lessons_reviewer_agent" CHECK (
         "reviewedByAgentId" IS NULL OR "reviewedByKind" = 'agent'),
       CONSTRAINT "lessons_reviewed" CHECK (
         ("status" IN ('pending', 'parked')) = ("reviewedByKind" IS NULL)),
       CONSTRAINT "lessons_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "lessons_task_fkey" FOREIGN KEY ("instanceTaskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE SET NULL ("instanceTaskId") ON UPDATE CASCADE,
       CONSTRAINT "lessons_session_fkey" FOREIGN KEY ("instanceSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("instanceSessionId") ON UPDATE CASCADE,
       CONSTRAINT "lessons_writer_fkey" FOREIGN KEY ("writtenByAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("writtenByAgentId") ON UPDATE CASCADE,
       CONSTRAINT "lessons_reviewer_fkey" FOREIGN KEY ("reviewedByAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("reviewedByAgentId") ON UPDATE CASCADE
     )`,
  );
  await run(transaction, `CREATE INDEX "lessons_userId_status" ON "lessons" ("userId", "status")`);
  await run(
    transaction,
    `CREATE INDEX "lessons_instanceTaskId" ON "lessons" ("instanceTaskId")
       WHERE "instanceTaskId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "lessons_instanceSessionId" ON "lessons" ("instanceSessionId")
       WHERE "instanceSessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "lessons_writtenByAgentId" ON "lessons" ("writtenByAgentId")
       WHERE "writtenByAgentId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "lessons_reviewedByAgentId" ON "lessons" ("reviewedByAgentId")
       WHERE "reviewedByAgentId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE TABLE "lessonPlans" (
       "lessonId" BIGINT NOT NULL,
       "planId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "kind" TEXT NOT NULL,
       PRIMARY KEY ("lessonId", "planId", "kind"),
       CONSTRAINT "lessonPlans_kind_check" CHECK ("kind" IN ('from', 'applied')),
       CONSTRAINT "lessonPlans_lesson_fkey" FOREIGN KEY ("lessonId", "userId")
         REFERENCES "lessons" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "lessonPlans_plan_fkey" FOREIGN KEY ("planId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED
     )`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "lessonPlans_one_from" ON "lessonPlans" ("lessonId") WHERE "kind" = 'from'`,
  );
  await run(transaction, `CREATE INDEX "lessonPlans_planId" ON "lessonPlans" ("planId")`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "lessonPlans"`);
  await run(transaction, `DROP TABLE "lessons"`);
  await run(
    transaction,
    `ALTER TABLE "boardPlans"
       DROP COLUMN "level",
       DROP COLUMN "style",
       DROP COLUMN "rigor",
       DROP COLUMN "parentPlanId",
       DROP COLUMN "supersedesPlanId",
       DROP COLUMN "paragraphs",
       DROP COLUMN "intentSource",
       DROP COLUMN "intentMessageId",
       DROP COLUMN "styleFields",
       DROP COLUMN "measures",
       DROP COLUMN "budgetMinutes",
       DROP COLUMN "budgetCostUsd"`,
  );
};
