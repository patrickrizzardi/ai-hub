import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "ciRunWatches" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "sessionId" UUID NOT NULL,
       "projectId" BIGINT NOT NULL,
       "repositorySlug" TEXT NOT NULL,
       "runId" BIGINT,
       "workflow" TEXT,
       "branch" TEXT,
       "since" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "ciRunWatches_named_check"
         CHECK ("runId" IS NOT NULL OR ("workflow" IS NOT NULL AND "branch" IS NOT NULL)),
       CONSTRAINT "ciRunWatches_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "ciRunWatches_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  await sequelize.query(
    `CREATE UNIQUE INDEX "ciRunWatches_sessionRun" ON "ciRunWatches" ("sessionId", "runId")
       WHERE "runId" IS NOT NULL`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`DROP TABLE "ciRunWatches"`, { transaction });
};
