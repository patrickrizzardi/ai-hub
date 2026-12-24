import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "githubPulls" (
       "projectId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "number" INTEGER NOT NULL,
       "state" TEXT NOT NULL,
       "draft" BOOLEAN NOT NULL DEFAULT false,
       "title" TEXT NOT NULL DEFAULT '',
       "body" TEXT NOT NULL DEFAULT '',
       "htmlUrl" TEXT NOT NULL DEFAULT '',
       "headSha" TEXT NOT NULL DEFAULT '',
       "headRef" TEXT NOT NULL DEFAULT '',
       "headRepoSlug" TEXT,
       "baseRef" TEXT NOT NULL DEFAULT '',
       "labels" JSONB NOT NULL DEFAULT '[]'::jsonb,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "endedAt" TIMESTAMP WITH TIME ZONE,
       "ciStatus" TEXT NOT NULL DEFAULT 'none',
       "ciPassed" INTEGER NOT NULL DEFAULT 0,
       "ciFailed" INTEGER NOT NULL DEFAULT 0,
       "ciPending" INTEGER NOT NULL DEFAULT 0,
       "ciSkipped" INTEGER NOT NULL DEFAULT 0,
       "ciHeadSha" TEXT NOT NULL DEFAULT '',
       "ciCheckedAt" TIMESTAMP WITH TIME ZONE,
       "syncedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       PRIMARY KEY ("projectId", "number"),
       CONSTRAINT "githubPulls_state_check" CHECK ("state" IN ('open', 'merged', 'closed')),
       CONSTRAINT "githubPulls_ciStatus_check"
         CHECK ("ciStatus" IN ('none', 'pending', 'pass', 'fail')),
       CONSTRAINT "githubPulls_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "githubPulls_headSha" ON "githubPulls" ("projectId", "headSha")`,
    { transaction },
  );
  await sequelize.query(
    `CREATE TABLE "githubPullSyncs" (
       "projectId" BIGINT PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "syncedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "closedListedAt" TIMESTAMP WITH TIME ZONE,
       "closedTruncated" BOOLEAN NOT NULL DEFAULT false,
       CONSTRAINT "githubPullSyncs_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`DROP TABLE "githubPullSyncs"`, { transaction });
  await sequelize.query(`DROP TABLE "githubPulls"`, { transaction });
};
