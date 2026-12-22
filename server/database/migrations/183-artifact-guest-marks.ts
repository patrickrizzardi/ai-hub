import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       DROP CONSTRAINT "artifactMarks_source_check",
       ADD COLUMN "authorName" TEXT,
       ADD COLUMN "guestId" TEXT`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       ADD CONSTRAINT "artifactMarks_source_check" CHECK (
         ("source" = 'owner' AND "authorEmail" IS NULL AND "authorName" IS NULL
            AND "guestId" IS NULL AND "shareId" IS NULL AND "submissionId" IS NULL)
         OR ("source" = 'external' AND "shareId" IS NOT NULL AND "submissionId" IS NOT NULL
            AND (("authorEmail" IS NOT NULL AND "authorName" IS NULL AND "guestId" IS NULL)
              OR ("authorEmail" IS NULL AND "authorName" IS NOT NULL AND "guestId" IS NOT NULL
                  AND char_length("authorName") BETWEEN 1 AND 40)))),
       ADD CONSTRAINT "artifactMarks_guestId_check" CHECK (
         "guestId" IS NULL OR "guestId" ~ '^[A-Za-z0-9_-]{22,64}$')`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactShares" DROP CONSTRAINT "artifactShares_marksWrite_check"`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `DELETE FROM "artifactMarks" WHERE "source" = 'external' AND "authorEmail" IS NULL`,
  );
  await run(
    transaction,
    `UPDATE "artifactShares" SET "marks" = 'read' WHERE "access" = 'public' AND "marks" = 'write'`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactShares"
       ADD CONSTRAINT "artifactShares_marksWrite_check" CHECK (
         "marks" <> 'write' OR "access" = 'email')`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       DROP CONSTRAINT "artifactMarks_guestId_check",
       DROP CONSTRAINT "artifactMarks_source_check",
       DROP COLUMN "guestId",
       DROP COLUMN "authorName"`,
  );
  await run(
    transaction,
    `ALTER TABLE "artifactMarks"
       ADD CONSTRAINT "artifactMarks_source_check" CHECK (
         ("source" = 'owner' AND "authorEmail" IS NULL AND "shareId" IS NULL
            AND "submissionId" IS NULL)
         OR ("source" = 'external' AND "authorEmail" IS NOT NULL AND "shareId" IS NOT NULL
            AND "submissionId" IS NOT NULL))`,
  );
};
