import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Which agent marked a lesson applied (mark_lesson_applied, modules/board/lessons.ts).
 *
 * lessons.appliedByAgentId: the agent whose session marked the lesson applied, held to the lesson's
 * own user by the (id, userId) key of agents, as writtenByAgentId and reviewedByAgentId are.
 * Deleting that agent nulls this column alone and leaves the lesson. It is kept apart from
 * reviewedByKind and reviewedByAgentId, which keep naming whoever approved the lesson. Null on a
 * lesson the owner marked applied himself, and on every lesson not applied (the check).
 *
 * Only adds: one nullable column, its check, its key and an index for the key's deletes. Every
 * lesson from before reads as not marked by an agent. The down drops them, and with them which
 * agent marked each lesson applied.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "lessons" ADD COLUMN "appliedByAgentId" BIGINT,
       ADD CONSTRAINT "lessons_appliedBy_check"
         CHECK ("appliedByAgentId" IS NULL OR "status" = 'applied'),
       ADD CONSTRAINT "lessons_appliedBy_fkey" FOREIGN KEY ("appliedByAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("appliedByAgentId")
         ON UPDATE CASCADE`,
  );
  // an agent's delete finds the lessons it marked applied without reading every lesson
  await run(
    transaction,
    `CREATE INDEX "lessons_appliedByAgentId" ON "lessons" ("appliedByAgentId")
       WHERE "appliedByAgentId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP INDEX "lessons_appliedByAgentId"');
  await run(
    transaction,
    `ALTER TABLE "lessons" DROP CONSTRAINT "lessons_appliedBy_fkey",
       DROP CONSTRAINT "lessons_appliedBy_check",
       DROP COLUMN "appliedByAgentId"`,
  );
};
