import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Every plan belongs to a project. boardPlans.projectId (migration 52) becomes NOT NULL, and its key
 * to projects (projectId, userId) refuses the delete of a project that still has plans (ON DELETE
 * RESTRICT) instead of nulling the plan's project, which NOT NULL could not take. ON UPDATE CASCADE
 * stays.
 *
 * The up changes no row. It refuses to run, naming how many, while any plan has no project: such a
 * plan is given a project, or deleted, by hand first, since which project it belongs to is the
 * owner's call. The down makes the column nullable again and puts back 52's key, ON DELETE SET NULL
 * ("projectId").
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `DO $$
     DECLARE orphans BIGINT;
     BEGIN
       SELECT count(*) INTO orphans FROM "boardPlans" WHERE "projectId" IS NULL;
       IF orphans > 0 THEN
         RAISE EXCEPTION '% board plan(s) have no project; give each a project (or delete it) before this migration, since every plan must belong to one', orphans;
       END IF;
     END $$`,
  );
  await run(
    transaction,
    `ALTER TABLE "boardPlans" ALTER COLUMN "projectId" SET NOT NULL,
       DROP CONSTRAINT "boardPlans_project_fkey",
       ADD CONSTRAINT "boardPlans_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" ALTER COLUMN "projectId" DROP NOT NULL,
       DROP CONSTRAINT "boardPlans_project_fkey",
       ADD CONSTRAINT "boardPlans_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE SET NULL ("projectId") ON UPDATE CASCADE`,
  );
};
