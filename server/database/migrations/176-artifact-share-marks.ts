import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifactShares"
       ADD COLUMN "marks" TEXT NOT NULL DEFAULT 'hidden',
       ADD COLUMN "lastIntakeError" TEXT,
       ADD CONSTRAINT "artifactShares_marks_check" CHECK (
         "marks" IN ('hidden', 'read', 'write')),
       ADD CONSTRAINT "artifactShares_marksWrite_check" CHECK (
         "marks" <> 'write' OR "access" = 'email')`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       ADD COLUMN "source" TEXT NOT NULL DEFAULT 'owner',
       ADD COLUMN "authorEmail" TEXT,
       ADD COLUMN "shareId" UUID,
       ADD COLUMN "submissionId" TEXT,
       ADD CONSTRAINT "artifactMarks_source_check" CHECK (
         ("source" = 'owner' AND "authorEmail" IS NULL AND "shareId" IS NULL
            AND "submissionId" IS NULL)
         OR ("source" = 'external' AND "authorEmail" IS NOT NULL AND "shareId" IS NOT NULL
            AND "submissionId" IS NOT NULL)),
       ADD CONSTRAINT "artifactMarks_share_fkey" FOREIGN KEY ("shareId")
         REFERENCES "artifactShares" ("id") ON DELETE CASCADE`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "artifactMarks_submission_key"
       ON "artifactMarks" ("shareId", "submissionId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DELETE FROM "artifactMarks" WHERE "source" = 'external'`);
  await run(transaction, `DROP INDEX "artifactMarks_submission_key"`);
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       DROP CONSTRAINT "artifactMarks_share_fkey",
       DROP CONSTRAINT "artifactMarks_source_check",
       DROP COLUMN "submissionId",
       DROP COLUMN "shareId",
       DROP COLUMN "authorEmail",
       DROP COLUMN "source"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactShares"
       DROP CONSTRAINT "artifactShares_marksWrite_check",
       DROP CONSTRAINT "artifactShares_marks_check",
       DROP COLUMN "lastIntakeError",
       DROP COLUMN "marks"`,
  );
};
