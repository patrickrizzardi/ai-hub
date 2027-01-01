import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" ADD COLUMN "lineKey" TEXT, ADD COLUMN "noParentReason" TEXT,
       ADD CONSTRAINT "boardPlans_lineKey_check" CHECK (length(btrim("lineKey")) > 0),
       ADD CONSTRAINT "boardPlans_noParentReason_check"
         CHECK ("noParentReason" IS NULL
           OR ("parentPlanId" IS NULL AND length(btrim("noParentReason")) > 0))`,
  );
  await run(
    transaction,
    `UPDATE "boardPlans" child SET "lineKey" = COALESCE(
       CASE WHEN child."style" = 'experiment' THEN child."styleFields"->>'lineKey' END,
       (SELECT session."lineKey" FROM "planSessions" session
         WHERE session."planId" = child."id" AND session."userId" = child."userId"
           AND session."parentPlanId" = child."parentPlanId" AND session."lineKey" IS NOT NULL
         ORDER BY session."id" DESC LIMIT 1),
       (SELECT line->>'key' FROM "boardPlans" parent,
          jsonb_array_elements(CASE WHEN jsonb_typeof(parent."styleFields"->'lines') = 'array'
            THEN parent."styleFields"->'lines' ELSE '[]'::jsonb END) line
         WHERE parent."id" = child."parentPlanId" AND parent."userId" = child."userId"
           AND line->'childPlanIds' @> to_jsonb(child."id") LIMIT 1))
     WHERE child."parentPlanId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" DROP CONSTRAINT "boardPlans_noParentReason_check",
       DROP CONSTRAINT "boardPlans_lineKey_check",
       DROP COLUMN "noParentReason", DROP COLUMN "lineKey"`,
  );
};
