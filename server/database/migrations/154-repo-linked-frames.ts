import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions"
       ADD COLUMN "repoProjectId" BIGINT,
       ADD COLUMN "repoPath" TEXT,
       ADD COLUMN "repoRef" TEXT`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" DROP CONSTRAINT "artifactFrameRevisions_kind_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" ADD CONSTRAINT "artifactFrameRevisions_kind_check"
       CHECK ("kind" IN ('html', 'markdown', 'video', 'screenshot', 'repo'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" ADD CONSTRAINT "artifactFrameRevisions_repo_check" CHECK (
       CASE WHEN "kind" = 'repo'
         THEN "repoPath" IS NOT NULL AND char_length("repoPath") BETWEEN 1 AND 1000
           AND ("repoRef" IS NULL OR char_length("repoRef") BETWEEN 1 AND 200)
           AND "content" = ''
         ELSE "repoProjectId" IS NULL AND "repoPath" IS NULL AND "repoRef" IS NULL
       END)`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" ADD CONSTRAINT "artifactFrameRevisions_repoProject_fkey"
       FOREIGN KEY ("repoProjectId", "userId") REFERENCES "projects" ("id", "userId")
       ON DELETE SET NULL ("repoProjectId") ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactFrameRevisions_repoProjectId" ON "artifactFrameRevisions" ("repoProjectId")
       WHERE "repoProjectId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `DELETE FROM "artifactFrames" WHERE "id" IN (
       SELECT DISTINCT "frameId" FROM "artifactFrameRevisions" WHERE "kind" = 'repo')`,
  );
  await run(transaction, `DROP INDEX "artifactFrameRevisions_repoProjectId"`);
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" DROP CONSTRAINT "artifactFrameRevisions_repoProject_fkey"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" DROP CONSTRAINT "artifactFrameRevisions_repo_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" DROP CONSTRAINT "artifactFrameRevisions_kind_check"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions" ADD CONSTRAINT "artifactFrameRevisions_kind_check"
       CHECK ("kind" IN ('html', 'markdown', 'video', 'screenshot'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactFrameRevisions"
       DROP COLUMN "repoProjectId", DROP COLUMN "repoPath", DROP COLUMN "repoRef"`,
  );
};
