import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "githubPulls" ADD COLUMN "ciFailedChecks" JSONB NOT NULL DEFAULT '[]'::jsonb`,
    { transaction },
  );
  await sequelize.query(
    `CREATE TABLE "githubPullHolds" (
       "projectId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "number" INTEGER NOT NULL,
       "headSha" TEXT NOT NULL,
       "reason" TEXT NOT NULL,
       "recordedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       PRIMARY KEY ("projectId", "number"),
       CONSTRAINT "githubPullHolds_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  await sequelize.query(
    `CREATE TABLE "githubPullSyncFailures" (
       "projectId" BIGINT PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "failedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "githubPullSyncFailures_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`DROP TABLE "githubPullSyncFailures"`, { transaction });
  await sequelize.query(`DROP TABLE "githubPullHolds"`, { transaction });
  await sequelize.query(`ALTER TABLE "githubPulls" DROP COLUMN "ciFailedChecks"`, { transaction });
};
