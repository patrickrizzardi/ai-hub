import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A plan's status follows its cards (server/modules/board/planStatus.ts), and this migration brings
 * the plans that exist to what those rules say.
 *
 * boardPlans.statusByHand: true once the owner set the plan's status by hand (PATCH /plans/:id) or an
 * agent cancelled it (archive_plan); a status the hub derived from the cards leaves it false. A card
 * move never overrides a hand-set status, except a reopen of a card (planStatus.ts). Every plan that
 * is done or cancelled now is marked: before this migration nothing derived a status, so each of
 * those was set by a person or an agent, and a card added to it later must not revive it.
 *
 * Backfill, the one rewrite of existing data. Only a plan that is backlog, queued or inProgress, that
 * has at least one card, and that is not awaiting or rejected by the owner (approval) changes:
 *  - every card done or cancelled, at least one done: done;
 *  - every card cancelled: cancelled;
 *  - otherwise, some card is inProgress, needsReview, inReview or done, and the plan is backlog or
 *    queued: inProgress.
 * Any other plan keeps its status (a plan with no card, a plan already inProgress with open cards, a
 * plan already done or cancelled, a plan held by the owner's approval). Each changed plan's version
 * moves, so an open client's edit is refused as stale.
 *
 * boardPlanStatusBackfills holds each changed plan's old status and the status this migration gave
 * it. The down puts the old status back on each such plan that still has the status this migration
 * gave it; a plan someone moved since (the owner, or a card move) keeps what it has, since that
 * status is a later decision. The down then drops the table and the column.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" ADD COLUMN "statusByHand" BOOLEAN NOT NULL DEFAULT false`,
  );
  await run(
    transaction,
    `UPDATE "boardPlans" SET "statusByHand" = true WHERE "status" IN ('done', 'cancelled')`,
  );
  await run(
    transaction,
    `CREATE TABLE "boardPlanStatusBackfills" (
       "planId" BIGINT PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "oldStatus" TEXT NOT NULL,
       "newStatus" TEXT NOT NULL,
       CONSTRAINT "boardPlanStatusBackfills_plan_fkey" FOREIGN KEY ("planId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `INSERT INTO "boardPlanStatusBackfills" ("planId", "userId", "oldStatus", "newStatus")
     SELECT "id", "userId", "status", "derived"
       FROM (
         SELECT p."id", p."userId", p."status",
                CASE
                  WHEN count(*) = count(*) FILTER (WHERE t."status" IN ('done', 'cancelled'))
                   AND count(*) FILTER (WHERE t."status" = 'done') > 0 THEN 'done'
                  WHEN count(*) = count(*) FILTER (WHERE t."status" = 'cancelled') THEN 'cancelled'
                  WHEN p."status" <> 'inProgress'
                   AND count(*) FILTER (
                         WHERE t."status" IN ('inProgress', 'needsReview', 'inReview', 'done')
                       ) > 0 THEN 'inProgress'
                END AS "derived"
           FROM "boardPlans" p
           JOIN "tasks" t ON t."planId" = p."id" AND t."userId" = p."userId"
          WHERE p."status" IN ('backlog', 'queued', 'inProgress')
            AND (p."approval" IS NULL OR p."approval" = 'approved')
          GROUP BY p."id", p."userId", p."status"
       ) derivation
      WHERE "derived" IS NOT NULL AND "derived" <> "status"`,
  );
  await run(
    transaction,
    `UPDATE "boardPlans" p
        SET "status" = b."newStatus", "version" = p."version" + 1, "updatedAt" = now()
       FROM "boardPlanStatusBackfills" b
      WHERE b."planId" = p."id" AND b."userId" = p."userId"`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `UPDATE "boardPlans" p
        SET "status" = b."oldStatus", "version" = p."version" + 1, "updatedAt" = now()
       FROM "boardPlanStatusBackfills" b
      WHERE b."planId" = p."id" AND b."userId" = p."userId" AND p."status" = b."newStatus"`,
  );
  await run(transaction, `DROP TABLE "boardPlanStatusBackfills"`);
  await run(transaction, `ALTER TABLE "boardPlans" DROP COLUMN "statusByHand"`);
};
