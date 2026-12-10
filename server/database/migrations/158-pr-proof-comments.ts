import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The hub's proof comment on a GitHub pull request (server/modules/proofComment/): one row per
 * (project, pull request), the comment the hub keeps current in place.
 *  - commentId: GitHub's id of the comment, so the next head's verdict edits it instead of posting
 *    another; null until the first post succeeds.
 *  - bodyHash: the hash of the body last written, so a pass that would write the same text spends no
 *    GitHub request; null together with commentId.
 *  - failure: why the last write was refused, null after a write that worked.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "prProofComments" (
       "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "prNumber" INTEGER NOT NULL,
       "commentId" BIGINT,
       "bodyHash" TEXT,
       "failure" TEXT,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "prProofComments_prNumber_check" CHECK ("prNumber" >= 1),
       CONSTRAINT "prProofComments_written_check" CHECK (
         ("commentId" IS NULL) = ("bodyHash" IS NULL)),
       CONSTRAINT "prProofComments_pull_key" UNIQUE ("projectId", "prNumber"),
       CONSTRAINT "prProofComments_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "prProofComments_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "prProofComments"`);
};
